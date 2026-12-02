'use strict';
const express = require('express');
const QRCode = require('qrcode');
const crypto = require('crypto');
const os = require('os');
const path = require('path');

const PORT = process.env.PORT || 3000;
const ADMIN_PIN = String(process.env.ADMIN_PIN || '2026');           // set ADMIN_PIN before the event
const PUBLIC_URL = (process.env.PUBLIC_URL || '').replace(/\/$/, ''); // optional, e.g. http://192.168.1.20:3000
const MAX_NAME = 40;

const app = express();
app.set('trust proxy', true);
app.use(express.json({ limit: '10kb' }));
app.use(express.static(path.join(__dirname, 'public')));

/* ---------- state (in memory) ---------- */
let names = [];
let sceneState = { state: 'collecting', payload: null };
const clients = new Set();

const newId = () => crypto.randomBytes(6).toString('hex');
const cleanName = (raw) => String(raw ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
const broadcast = (event, data) => {
  const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of clients) res.write(msg);
};
setInterval(() => { for (const res of clients) res.write(': keep-alive\n\n'); }, 25000).unref();

/* ---------- live updates (Server-Sent Events) ---------- */
app.get('/api/events', (req, res) => {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write(`event: sync\ndata: ${JSON.stringify({ names, sceneState })}\n\n`);
  clients.add(res);
  req.on('close', () => clients.delete(res));
});

/* ---------- QR code ---------- */
const lanIp = () => {
  for (const list of Object.values(os.networkInterfaces())) {
    for (const i of list || []) if (i.family === 'IPv4' && !i.internal) return i.address;
  }
  return null;
};
// If the big screen was opened as http://localhost:3000, phones cannot reach "localhost",
// so the QR code must point at this computer's network address instead.
function joinUrl(req) {
  if (PUBLIC_URL) return `${PUBLIC_URL}/submit.html`;
  let host = req.get('host') || `localhost:${PORT}`;
  if (/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host)) {
    const ip = lanIp();
    if (ip) host = `${ip}:${PORT}`;
  }
  return `${req.get('x-forwarded-proto') || req.protocol}://${host}/submit.html`;
}
const qrCache = new Map();
app.get('/api/qr', async (req, res) => {
  try {
    const url = joinUrl(req);
    if (!qrCache.has(url)) {
      qrCache.set(url, await QRCode.toDataURL(url, { margin: 2, width: 480, color: { dark: '#0c1a2b', light: '#ffffff' } }));
    }
    res.json({ url, qr: qrCache.get(url) });
  } catch (err) {
    console.error('QR error:', err);
    res.status(500).json({ error: 'Could not create the QR code.' });
  }
});

/* ---------- guests add a name (public) ---------- */
const hits = new Map(); // ip -> recent submit times
setInterval(() => hits.clear(), 10 * 60 * 1000).unref();
const tooMany = (ip, max, windowMs) => {
  const now = Date.now();
  const list = (hits.get(ip) || []).filter((t) => now - t < windowMs);
  list.push(now);
  hits.set(ip, list);
  return list.length > max;
};

app.post('/api/names', (req, res) => {
  if (tooMany(req.ip, 8, 60000)) {
    return res.status(429).json({ error: 'Too many names from this device. Wait a minute and try again.' });
  }
  const name = cleanName(req.body && req.body.name);
  if (!name) return res.status(400).json({ error: 'Enter your name.' });
  if (name.length > MAX_NAME) return res.status(400).json({ error: `Names can be up to ${MAX_NAME} characters.` });

  const entry = { id: newId(), name, featured: false }; // guests can never set "featured"
  names.push(entry);
  broadcast('name:new', entry);
  res.status(201).json(entry);
});

/* ---------- admin (PIN is checked here on the server) ---------- */
const tokens = new Set();
const fails = new Map(); // ip -> { count, until }
const safeEqual = (a, b) => {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

app.post('/api/admin/auth', (req, res) => {
  const f = fails.get(req.ip) || { count: 0, until: 0 };
  if (f.until > Date.now()) return res.status(429).json({ error: 'Too many attempts. Wait a minute and try again.' });
  if (safeEqual(String((req.body && req.body.pin) ?? '').trim(), ADMIN_PIN)) {
    fails.delete(req.ip);
    const token = crypto.randomBytes(16).toString('hex');
    tokens.add(token);
    return res.json({ success: true, token });
  }
  f.count += 1;
  if (f.count >= 5) { f.count = 0; f.until = Date.now() + 60000; }
  fails.set(req.ip, f);
  res.status(401).json({ error: 'Incorrect PIN.' });
});

const requireAdmin = (req, res, next) =>
  tokens.has(req.get('x-admin-token')) ? next() : res.status(401).json({ error: 'Sign in again.' });

// Reveal the president: one featured name at a time. If the same name was already
// submitted by a guest, that entry is upgraded instead of being skipped.
app.post('/api/admin/vip', requireAdmin, (req, res) => {
  const name = cleanName(req.body && req.body.name);
  if (!name || name.length > MAX_NAME) {
    return res.status(400).json({ error: `Enter the name to show, up to ${MAX_NAME} characters.` });
  }
  const current = names.find((n) => n.featured);
  if (current && current.name.toLowerCase() !== name.toLowerCase()) {
    names = names.filter((n) => n !== current);
    broadcast('name:deleted', { id: current.id });
  }
  let entry = names.find((n) => n.featured);
  if (!entry) {
    const existing = names.find((n) => n.name.toLowerCase() === name.toLowerCase());
    if (existing) { existing.featured = true; entry = existing; broadcast('name:updated', existing); }
    else { entry = { id: newId(), name, featured: true }; names.push(entry); broadcast('name:new', entry); }
  }
  sceneState = { state: 'zoom', payload: { name: entry.name } };
  broadcast('scene:change', sceneState);
  res.json({ success: true });
});

app.post('/api/admin/scene', requireAdmin, (req, res) => {
  const state = req.body && req.body.state;
  if (!['collecting', 'title'].includes(state)) return res.status(400).json({ error: 'Unknown scene.' });
  sceneState = { state, payload: null };
  broadcast('scene:change', sceneState);
  res.json({ success: true });
});

const DEMO = [
  'Ir. Tan Eng Tat', 'Ts. Teh Seng Khoon', 'Engr. Lim Chee Keong', 'Ts. Dr. Karen Wong',
  'Ir. Chong Wei Ming', 'Ts. Alvin Lee', 'Engr. David Ooi', 'Ts. Bernard Tan',
  'Ir. Khor Swee Heng', 'Ts. Grace Chew', 'Ts. Chan May Ling', 'Ir. Saravanan A/L Raman',
  'Ir. Dr. Lim Wei Hong', 'Ts. Noraini Binti Hassan', 'Engr. Mohamed Farid', 'Ts. Steven Chong',
  'Ir. Lee Boon Hau', 'Ts. Wong Mei Ling', 'Engr. Ramesh Kumar', 'Ts. Fadzil Bin Omar',
];
app.post('/api/admin/seed', requireAdmin, (req, res) => {
  const count = Math.min(Math.max(parseInt(req.body && req.body.count, 10) || 5, 1), DEMO.length);
  const pool = [...DEMO];
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  const added = pool.slice(0, count).map((name) => ({ id: newId(), name, featured: false }));
  names.push(...added);
  broadcast('names:batch', added);
  res.status(201).json({ success: true, added: added.length });
});

app.post('/api/admin/names/:id/delete', requireAdmin, (req, res) => {
  names = names.filter((n) => n.id !== req.params.id);
  broadcast('name:deleted', { id: req.params.id });
  res.json({ success: true });
});

app.post('/api/admin/reset', requireAdmin, (req, res) => {
  names = [];
  sceneState = { state: 'collecting', payload: null };
  broadcast('name:reset', {});
  broadcast('scene:change', sceneState);
  res.json({ success: true });
});

app.listen(PORT, '0.0.0.0', () => {
  const ip = lanIp() || 'localhost';
  console.log(`TAM 80th wall of names is running on port ${PORT}`);
  console.log(`  Big screen   http://localhost:${PORT}/display.html`);
  console.log(`  Control      http://localhost:${PORT}/admin.html`);
  console.log(`  Guests join  http://${ip}:${PORT}/submit.html`);
  if (ADMIN_PIN === '2026') console.warn('  Warning: still using the default admin PIN. Set ADMIN_PIN before the event.');
});
