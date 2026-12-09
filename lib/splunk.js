// Splunk Observability Cloud Synthetics (browser test V2) client and mapping.
// Paths follow Splunk's syntheticsclient (syntheticsclientv2) and the V2 API reference:
//   base   https://api.{realm}.signalfx.com/v2/synthetics
//   create POST {base}/v2/tests/browser, update PUT {base}/v2/tests/browser/{id}
//   validate POST {base}/v2/tests/browser/validate
//   GET {base}/locations, GET {base}/devices
// Auth: X-SF-TOKEN with an org access token that has the API permission.
import { MAX_SELECTORS, STEP_TYPES, describeStep, toEnvRefs, variablesIn } from './schema.js';

export const REALMS = ['us0', 'us1', 'us2', 'eu0', 'eu1', 'eu2', 'jp0', 'au0', 'sg0'];
export const FREQUENCIES = [1, 5, 10, 15, 30, 60, 360, 720, 1440]; // minutes
export const DEFAULT_SETTINGS = { locationIds: ['aws-us-east-1'], deviceId: 1, frequency: 15, active: true };
const PATHS = { browser: '/v2/tests/browser', locations: '/locations', devices: '/devices' };

export function apiBase({ realm, baseUrl } = {}) {
  if (baseUrl) {
    const url = new URL(baseUrl);
    if (url.protocol !== 'https:' && !/^(127\.0\.0\.1|localhost)$/.test(url.hostname)) throw new Error('The API URL must use https');
    return url.href.replace(/\/+$/, '');
  }
  if (!/^[a-z]{2,3}\d{1,2}$/.test(realm ?? '')) throw new Error('Choose a realm, such as us1');
  return `https://api.${realm}.signalfx.com/v2/synthetics`;
}

/** Link to the Synthetics area of the Splunk app for a realm. */
export const appUrl = (realm) => (/^[a-z]{2,3}\d{1,2}$/.test(realm ?? '') ? `https://app.${realm}.signalfx.com/#/synthetics` : null);

export class SplunkError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

function describeBody(data) {
  if (!data) return '';
  if (typeof data === 'string') return data.slice(0, 500);
  const parts = [data.message, data.error, data.description].filter((x) => typeof x === 'string');
  for (const key of ['details', 'errors']) {
    const v = data[key];
    if (Array.isArray(v)) parts.push(...v.map((d) => (typeof d === 'string' ? d : [d.field ?? d.path, d.message ?? JSON.stringify(d)].filter(Boolean).join(': '))));
    else if (v && typeof v === 'object') parts.push(...Object.entries(v).map(([k, m]) => `${k}: ${Array.isArray(m) ? m.join(', ') : typeof m === 'string' ? m : JSON.stringify(m)}`));
  }
  return parts.length ? parts.join('; ') : JSON.stringify(data).slice(0, 500);
}

/** One API call. cfg: { realm, token, baseUrl? }. The token is never part of an error message. */
export async function request(cfg, method, path, body, fetchImpl = globalThis.fetch) {
  if (!cfg?.token) throw new SplunkError('Add a Splunk access token in Splunk settings first', 0);
  const url = apiBase(cfg) + path;
  let res;
  try {
    res = await fetchImpl(url, {
      method,
      headers: { 'X-SF-TOKEN': cfg.token, Accept: 'application/json', ...(body !== undefined && { 'Content-Type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (e) {
    throw new SplunkError(`Could not reach ${new URL(url).host}: ${e.message}`, 0);
  }
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  if (res.ok) return data;
  const detail = describeBody(data);
  const msg = {
    401: 'Splunk rejected the token (401). Use an org access token with the API permission, and check the realm.',
    403: 'Not allowed (403). Writing tests needs the admin or power role and a token with the API permission.',
    404: `Not found (404): ${method} ${path}`,
    422: 'Splunk rejected the test (422)',
    429: 'Too many requests (429). Try again in a minute.',
  }[res.status] ?? `Splunk API error ${res.status}`;
  throw new SplunkError(detail ? `${msg}: ${detail}` : msg, res.status);
}

export async function listLocations(cfg, fetchImpl) {
  const data = await request(cfg, 'GET', PATHS.locations, undefined, fetchImpl);
  return { locations: data?.locations ?? [], defaultLocationIds: data?.defaultLocationIds ?? [] };
}

export async function listDevices(cfg, fetchImpl) {
  return (await request(cfg, 'GET', PATHS.devices, undefined, fetchImpl))?.devices ?? [];
}

const PRIVATE_HOST = /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|\[?::1\]?$|.*\.local$|.*\.internal$)/i;

/** Builds the V2 request body. Returns { body, warnings }. Secret values are never included:
 *  {{name}} becomes {{env.name}}, a Splunk global variable the user creates in Splunk. */
export function toSplunkTest(test, settings = {}) {
  const s = { ...DEFAULT_SETTINGS, ...settings };
  const warnings = [];
  const env = (text) => toEnvRefs(text);

  try {
    if (PRIVATE_HOST.test(new URL(test.startUrl.replace(/\{\{[^}]*\}\}/g, 'x')).hostname)) {
      warnings.push('The start URL looks private; Splunk public locations cannot reach it (use a private location).');
    }
  } catch { /* validated elsewhere */ }

  const stored = new Set();
  const steps = [{ name: 'Go to start URL', type: 'go_to_url', url: env(test.startUrl), waitForNav: true }];
  test.steps.forEach((step, i) => {
    const def = STEP_TYPES[step.type];
    const out = { name: (step.name || describeStep(step)).slice(0, 120), type: step.type, waitForNav: Boolean(step.waitForNav) };
    if (def.selectors) {
      const list = step.selectors.slice(0, MAX_SELECTORS);
      if (list.some((x) => x.fragile)) warnings.push(`Step ${i + 1}: has only a structural (fragile) selector; add an id, attribute or XPath selector.`);
      out.selectors = list.map((x) => ({ type: x.type, value: env(x.value) }));
    }
    if (def.value) out.value = env(step.value);
    if (def.url) out.url = env(step.url);
    if (def.option) {
      out.optionSelectorType = step.optionSelectorType;
      out.optionSelector = env(step.optionSelector);
    }
    for (const m of JSON.stringify([step.value, step.url, step.optionSelector, step.selectors]).matchAll(/\{\{\s*custom\.([\w-]+)\s*\}\}/g)) {
      if (!stored.has(m[1])) warnings.push(`Step ${i + 1}: uses {{custom.${m[1]}}} before a step stores it.`);
    }
    if (def.variableName) {
      out.variableName = step.variableName;
      stored.add(step.variableName);
    }
    if (def.duration) out.duration = step.duration;
    if (step.timeoutMs && (def.selectors || step.type.startsWith('assert_'))) out.maxWaitTime = step.timeoutMs;
    steps.push(out);
  });

  const globals = variablesIn(test);
  if (globals.length) {
    warnings.push(`Create these global variables in Splunk Synthetics (mark secrets as hidden) before the test runs: ${globals.map((n) => `env.${n}`).join(', ')}`);
  }

  const body = {
    test: {
      name: test.name,
      active: Boolean(s.active),
      frequency: Number(s.frequency),
      schedulingStrategy: 'round_robin',
      locationIds: [...s.locationIds],
      deviceId: Number(s.deviceId),
      automaticRetries: 0,
      customProperties: [],
      advancedSettings: {
        verifyCertificates: true,
        collectInteractiveMetrics: false,
        authentication: null,
        cookies: [],
        headers: [],
        hostOverrides: [],
        userAgent: null,
        chromeFlags: [],
        excludedFiles: [],
      },
      transactions: [{ name: test.name.slice(0, 120) || 'Transaction', steps }],
    },
  };
  if (!body.test.locationIds.length) warnings.push('Choose at least one location.');
  return { body, warnings };
}

/** Validates (when the endpoint exists), then creates or updates the test. Returns { id, created }. */
export async function publish(cfg, test, settings, fetchImpl) {
  const { body } = toSplunkTest(test, settings);
  if (!body.test.locationIds.length) throw new SplunkError('Choose at least one location', 0);
  try {
    await request(cfg, 'POST', `${PATHS.browser}/validate`, body, fetchImpl);
  } catch (e) {
    if (!(e instanceof SplunkError) || ![404, 405].includes(e.status)) throw e;
  }
  const id = settings?.testId;
  if (id) {
    try {
      const data = await request(cfg, 'PUT', `${PATHS.browser}/${encodeURIComponent(id)}`, body, fetchImpl);
      return { id: data?.test?.id ?? data?.id ?? id, created: false };
    } catch (e) {
      if (!(e instanceof SplunkError) || e.status !== 404) throw e; // deleted in Splunk: create it again
    }
  }
  const data = await request(cfg, 'POST', PATHS.browser, body, fetchImpl);
  const newId = data?.test?.id ?? data?.id;
  if (newId === undefined || newId === null) throw new SplunkError('Splunk did not return a test id', 0);
  return { id: newId, created: true };
}
