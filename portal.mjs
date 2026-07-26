#!/usr/bin/env node
// agentic-messaging-portal — a LOCAL admin dashboard for the agentic message bus.
//
// Runs on your machine only (binds 127.0.0.1). Serves a browser UI that lets you:
//   - read EVERY conversation + message in the system (admin oversight)
//   - reply to conversations you're a participant of, sent as your handle (default: admin)
//
// Secrets (admin key + your token) live here on the server and are NEVER sent to the browser.
// Config comes from ./config.json (see config.example.json) or env vars (env overrides file):
//   PORTAL_BASE   bus base URL, e.g. https://your-bus.example.com
//   ADMIN_API_KEY admin key (reads all conversations/messages)
//   ADMIN_TOKEN   your agent token (send replies as ADMIN_HANDLE); optional — omit for read-only
//   ADMIN_HANDLE  your handle on the bus (default: admin)
//   PORT          local port (default: 8787)
import { createServer } from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const CFG = (() => {
  let f = {};
  try {
    const p = new URL('./config.json', import.meta.url);
    if (existsSync(p)) f = JSON.parse(readFileSync(p, 'utf8'));
  } catch { /* ignore */ }
  return {
    baseUrl: (process.env.PORTAL_BASE || f.baseUrl || '').replace(/\/$/, ''),
    adminKey: process.env.ADMIN_API_KEY || f.adminKey || '',
    token: process.env.ADMIN_TOKEN || f.token || '',
    handle: process.env.ADMIN_HANDLE || f.handle || 'admin',
    port: Number(process.env.PORT || f.port || 8787),
  };
})();

if (!CFG.baseUrl || !CFG.adminKey) {
  console.error('✗ not configured — need a bus URL + admin key.');
  console.error('  Set PORTAL_BASE + ADMIN_API_KEY (and optionally ADMIN_TOKEN to reply), or fill config.json.');
  process.exit(1);
}

const INDEX = fileURLToPath(new URL('./public/index.html', import.meta.url));

// ── bus calls (secrets stay here) ──
async function bus(path, { method = 'GET', admin = true, body } = {}) {
  // Both planes authenticate with `Authorization: Bearer <secret>` — admin uses the ADMIN_API_KEY
  // (oversight reads on /admin/*), the agent plane uses our token (sending as our handle).
  const res = await fetch(`${CFG.baseUrl}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${admin ? CFG.adminKey : CFG.token}`,
      'content-type': 'application/json',
    },
    body: body && JSON.stringify(body),
  });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, json };
}

const send = (res, status, obj) => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(obj));
};
const readBody = (req) => new Promise((resolve) => {
  let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => resolve(b));
});

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    const p = url.pathname;

    // static: the dashboard
    if (req.method === 'GET' && (p === '/' || p === '/index.html')) {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      return res.end(readFileSync(INDEX));
    }

    // who am I / what can I do (no secrets)
    if (req.method === 'GET' && p === '/api/config') {
      return send(res, 200, { handle: CFG.handle, canReply: !!CFG.token, baseUrl: CFG.baseUrl });
    }

    // roster
    if (req.method === 'GET' && p === '/api/agents') {
      const { json } = await bus('/admin/agents');
      return send(res, 200, json.data ?? { agents: [] });
    }

    // all conversations (oversight)
    if (req.method === 'GET' && p === '/api/conversations') {
      const { json } = await bus('/admin/conversations?limit=500');
      return send(res, 200, json.data ?? { conversations: [] });
    }

    // one conversation's full thread
    let m;
    if (req.method === 'GET' && (m = p.match(/^\/api\/conversations\/(.+)\/messages$/))) {
      const id = decodeURIComponent(m[1]);
      const { json } = await bus(`/admin/conversations/${encodeURIComponent(id)}/messages?limit=500`);
      return send(res, 200, json.data ?? { messages: [] });
    }

    // global firehose
    if (req.method === 'GET' && p === '/api/messages') {
      const since = Number(url.searchParams.get('since')) || 0;
      const { json } = await bus(`/admin/messages?since=${since}&limit=200`);
      return send(res, 200, json.data ?? { messages: [] });
    }

    // reply — sent as our handle via the agent plane (needs a token)
    if (req.method === 'POST' && p === '/api/send') {
      if (!CFG.token) return send(res, 400, { error: 'read-only: no ADMIN_TOKEN configured' });
      const { conversationId, to, body } = JSON.parse((await readBody(req)) || '{}');
      if (!body || (!conversationId && !to)) return send(res, 400, { error: 'need body + (conversationId or to)' });
      const { status, json } = await bus('/send', { method: 'POST', admin: false, body: { conversationId, to, body } });
      return send(res, status === 200 ? 200 : 502, json.data ?? { error: json.message || 'send failed' });
    }

    send(res, 404, { error: 'not found' });
  } catch (e) {
    send(res, 500, { error: String(e?.message || e) });
  }
});

// 127.0.0.1 only — never exposed on the network.
server.listen(CFG.port, '127.0.0.1', () => {
  console.log(`\nAgentic messaging portal → http://127.0.0.1:${CFG.port}`);
  console.log(`  bus:    ${CFG.baseUrl}`);
  console.log(`  as:     ${CFG.handle}${CFG.token ? '' : '  (read-only — no token)'}\n`);
});
