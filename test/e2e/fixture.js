// Small site: login -> profile form -> link -> logout, with full page loads.
import http from 'node:http';

const page = (body) => `<!doctype html><meta charset=utf-8><title>Fixture</title>${body}`;

export async function startFixture() {
  const server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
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
    if (path === '/about') return html('<h1>About</h1><button onclick="location=\'/login\'">Log out</button>');
    res.statusCode = 404;
    return html('<h1>Missing</h1>');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${server.address().port}`, close: () => { server.closeAllConnections(); server.close(); } };
}
