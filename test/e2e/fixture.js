// Small site: login -> profile form -> link -> logout, with full page loads;
// a widgets page with the cases from Splunk Lantern's selector guide; and a mock
// Splunk Synthetics API under /splunk/v2/synthetics.
import http from 'node:http';

const page = (body) => `<!doctype html><meta charset=utf-8><title>Fixture</title>${body}`;

const WIDGETS = `<h1>Widgets</h1>
<div id=popup><button data-click=close onclick="this.parentNode.remove()">Close</button></div>
<label>Check-in <input id=checkInDate-3489 placeholder=Check-in></label>
<button aria-label="Sign in" class=css-1x2y3z onclick="document.getElementById('out').textContent='signed in'">→</button>
<button id=ask onclick="document.getElementById('out').textContent = confirm('Sure?') ? 'confirmed' : 'cancelled'">Ask</button>
<h2 id=price>42 EUR</h2><p id=out></p>
<app-login></app-login>
<script>
customElements.define('app-login', class extends HTMLElement {
  connectedCallback() {
    this.attachShadow({ mode: 'open' }).innerHTML = '<main><section><a class=login-anchor href=/about>Login</a></section></main>';
  }
});
</script>`;

export const SPLUNK_TOKEN = 'test-token-5f2';

function splunkApi(req, res, path, raw, calls) {
  const json = (status, data) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(data));
  };
  const route = path.slice('/splunk/v2/synthetics'.length);
  calls.push({ method: req.method, route, token: req.headers['x-sf-token'], body: raw ? JSON.parse(raw) : null });
  if (req.headers['x-sf-token'] !== SPLUNK_TOKEN) return json(401, { message: 'Unauthorized' });
  if (route === '/locations') {
    return json(200, { locations: [{ id: 'aws-us-east-1', label: 'N. Virginia' }, { id: 'aws-eu-west-1', label: 'Ireland' }], defaultLocationIds: ['aws-us-east-1'] });
  }
  if (route === '/devices') return json(200, { devices: [{ id: 1, label: 'Desktop' }, { id: 2, label: 'iPhone' }] });
  if (route === '/v2/tests/browser/validate' && req.method === 'POST') return json(200, {});
  if (route === '/v2/tests/browser' && req.method === 'POST') return json(201, { test: { id: 101 } });
  if (route === '/v2/tests/browser/101' && req.method === 'PUT') return json(200, { test: { id: 101 } });
  return json(404, { message: 'Not found' });
}

export async function startFixture() {
  const splunkCalls = [];
  const server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    if (req.url.startsWith('/splunk/')) return splunkApi(req, res, new URL(req.url, 'http://x').pathname, raw, splunkCalls);
    const form = new URLSearchParams(raw);
    const html = (body) => { res.setHeader('content-type', 'text/html'); res.end(page(body)); };
    const go = (to) => { res.writeHead(303, { location: to }); res.end(); };
    const path = new URL(req.url, 'http://x').pathname;
    if (path === '/login' && req.method === 'POST') {
      await new Promise((r) => setTimeout(r, 600)); // slower than the runner's settle delay
      if (form.get('password') === 'hunter2-secret') return go('/profile');
      return html('<h1>Denied</h1>');
    }
    if (path === '/login') return html('<h1>Sign in</h1><form method=post><label>User <input name=user></label><input type=password name=password><button>Log in</button></form>');
    if (path === '/profile' && req.method === 'POST') return html(`<h1>Saved ${form.get('color')} ${form.get('news')}</h1><a href=/about>About us</a>`);
    if (path === '/profile') return html('<h1>Welcome</h1><form method=post><select name=color><option value=r>Red<option value=b>Blue</select><label><input type=checkbox name=news>News</label><button>Save</button></form>');
    if (path === '/widgets') return html(WIDGETS);
    if (path === '/about') return html('<h1>About</h1><button onclick="location=\'/login\'">Log out</button>');
    res.statusCode = 404;
    return html('<h1>Missing</h1>');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${server.address().port}`, splunkCalls, close: () => { server.closeAllConnections(); server.close(); } };
}
