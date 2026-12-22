// Restaurant Locator server (Node 18+, no dependencies).
//
//   node server/server.mjs            -> http://localhost:8080
//
// It serves the static app and two API routes:
//   GET /api/menu?url=<restaurant website>        menu items scraped from the site
//   GET /api/tripadvisor/search?lat&lon&radius    Tripadvisor ratings and reviews
//
// Environment variables:
//   PORT                     default 8080
//   TRIPADVISOR_API_KEY      Tripadvisor Content API key (optional; route returns 503 without it)
//   ALLOW_PRIVATE_FETCH=1    let the menu scraper reach private/localhost addresses (testing only)
//   TRIPADVISOR_BASE         override Tripadvisor API base (testing only)

import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dns from 'node:dns/promises';
import net from 'node:net';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT || 8080);
const TA_KEY = process.env.TRIPADVISOR_API_KEY || '';
const TA_BASE = process.env.TRIPADVISOR_BASE || 'https://api.content.tripadvisor.com/api/v1';
const ALLOW_PRIVATE = process.env.ALLOW_PRIVATE_FETCH === '1';
const TTL_MS = 60 * 60 * 1000; // keep cached upstream answers for one hour only
const MAX_BYTES = 2 * 1024 * 1024;

const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8', '.md': 'text/markdown; charset=utf-8',
  '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml',
};

// ---------- tiny cache ----------
const cache = new Map();
async function cached(key, fn) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.value;
  const value = await fn();
  cache.set(key, { at: Date.now(), value });
  return value;
}

// ---------- HTTP helpers ----------
function sendJson(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

function isPrivateIp(ip) {
  if (net.isIPv6(ip)) {
    const v = ip.toLowerCase();
    return v === '::1' || v === '::' || v.startsWith('fc') || v.startsWith('fd') || v.startsWith('fe80') ||
      v.startsWith('::ffff:127.') || v.startsWith('::ffff:10.') || v.startsWith('::ffff:192.168.');
  }
  const [a, b] = ip.split('.').map(Number);
  return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || a >= 224;
}

// Fetch a page for the menu scraper. Refuses non-http(s) URLs and private addresses,
// checks every redirect hop, and caps the response size.
async function safeFetchText(urlStr, depth = 0) {
  if (depth > 3) throw new Error('too many redirects');
  let url;
  try { url = new URL(urlStr); } catch { throw new Error('bad URL'); }
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('only http and https are allowed');
  if (!ALLOW_PRIVATE) {
    const addrs = net.isIP(url.hostname) ? [{ address: url.hostname }] : await dns.lookup(url.hostname, { all: true });
    if (addrs.some((a) => isPrivateIp(a.address))) throw new Error('address not allowed');
  }
  const res = await fetch(url, {
    redirect: 'manual',
    signal: AbortSignal.timeout(8000),
    headers: { 'User-Agent': 'RestaurantLocator/1.0 (menu lookup)', Accept: 'text/html,application/xhtml+xml' },
  });
  if ([301, 302, 303, 307, 308].includes(res.status)) {
    const loc = res.headers.get('location');
    if (!loc) throw new Error('redirect without location');
    return safeFetchText(new URL(loc, url).toString(), depth + 1);
  }
  if (!res.ok) throw new Error('site returned ' + res.status);
  const ctype = res.headers.get('content-type') || '';
  if (!ctype.includes('html')) throw new Error('not an HTML page');
  const buf = Buffer.from(await res.arrayBuffer());
  return { html: buf.subarray(0, MAX_BYTES).toString('utf8'), finalUrl: url.toString() };
}

// ---------- menu extraction ----------
const PRICE_RE = /((?:S\$|SGD\s?|RM\s?|US\$|\$|€|£)\s?\d{1,4}(?:[.,]\d{1,2})?)/i;
const ENT = { amp: '&', nbsp: ' ', quot: '"', apos: "'", lt: '<', gt: '>', ndash: '–', mdash: '—', rsquo: '’', lsquo: '‘' };

function htmlToLines(html) {
  let s = html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style|noscript|svg)[\s\S]*?<\/\1>/gi, '')
    .replace(/<h[1-6]\b[^>]*>/gi, '\n\u0001')
    .replace(/<\/?(p|li|div|tr|td|th|h[1-6]|br|section|article|dt|dd|ul|ol|table|header|footer|nav)\b[^>]*>/gi, '\n');
  s = s.replace(/<[^>]+>/g, ' ');
  s = s.replace(/&(#\d+|#x[0-9a-f]+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') {
      const code = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return String.fromCodePoint(code);
    }
    return ENT[e.toLowerCase()] ?? m;
  });
  return s.split('\n').map((l) => l.replace(/\s+/g, ' ').trim()).filter((l) => l && l !== '\u0001');
}

function extractMenuItems(html) {
  const lines = htmlToLines(html);
  const items = [];
  let section = '';
  let prev = '';
  for (const line of lines) {
    if (line.startsWith('\u0001')) { section = line.slice(1).trim(); prev = ''; continue; }
    const m = line.match(PRICE_RE);
    if (m) {
      let name = line.replace(m[0], '').replace(/[-–—|·:•]+\s*$/, '').replace(/^[-–—|·:•]+\s*/, '').trim();
      if (name.length < 2 && prev) name = prev;
      if (name.length >= 2 && name.length <= 120 && !/^(menu|prices?)$/i.test(name)) {
        items.push({ section: section || 'Menu', item: name, price: m[0].replace(/\s+/g, ' ').trim() });
      }
      prev = '';
    } else {
      prev = line.length <= 120 ? line : '';
    }
  }
  const seen = new Set();
  return items.filter((i) => {
    const k = (i.section + '|' + i.item + '|' + i.price).toLowerCase();
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  }).slice(0, 200);
}

// Find links on the homepage that look like a menu page (same site only).
function menuLinks(html, base) {
  const out = [];
  const re = /<a\b[^>]*href\s*=\s*["']([^"'#]+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  const baseHost = new URL(base).hostname;
  while ((m = re.exec(html))) {
    const text = m[2].replace(/<[^>]+>/g, ' ');
    if (!/menu|food|dining|eat|our dishes/i.test(m[1] + ' ' + text)) continue;
    try {
      const u = new URL(m[1], base);
      if (u.hostname === baseHost && !out.includes(u.toString())) out.push(u.toString());
    } catch { /* ignore bad links */ }
    if (out.length >= 2) break;
  }
  return out;
}

async function findMenu(website) {
  const home = await safeFetchText(website);
  const pages = [];
  const checked = [home.finalUrl];
  for (const link of menuLinks(home.html, home.finalUrl)) {
    try {
      const p = await safeFetchText(link);
      checked.push(p.finalUrl);
      pages.push(p);
    } catch { /* skip unreachable menu links */ }
  }
  pages.push(home);
  const items = [];
  for (const p of pages) items.push(...extractMenuItems(p.html));
  const seen = new Set();
  const unique = items.filter((i) => {
    const k = (i.item + '|' + i.price).toLowerCase();
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  return { items: unique.slice(0, 200), checked };
}

// ---------- Tripadvisor ----------
function priceFromTA(text) {
  const m = String(text || '').match(/\$+/);
  return m ? Math.min(4, m[0].length) : null;
}

async function taGet(pathAndQuery) {
  const sep = pathAndQuery.includes('?') ? '&' : '?';
  const res = await fetch(`${TA_BASE}${pathAndQuery}${sep}key=${encodeURIComponent(TA_KEY)}`, {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) throw new Error('Tripadvisor returned ' + res.status);
  return res.json();
}

async function tripadvisorSearch(lat, lon, radius) {
  const nearby = await taGet(`/location/nearby_search?latLong=${lat},${lon}&radius=${radius}&radiusUnit=km&category=restaurants&language=en`);
  const locations = (nearby.data || []).slice(0, 12);
  const restaurants = await Promise.all(locations.map(async (loc) => {
    const [details, reviews] = await Promise.all([
      cached('ta-details-' + loc.location_id, () => taGet(`/location/${loc.location_id}/details?language=en&currency=SGD`)),
      cached('ta-reviews-' + loc.location_id, () => taGet(`/location/${loc.location_id}/reviews?language=en&limit=5`).catch(() => ({ data: [] }))),
    ]);
    const lat2 = Number(details.latitude), lon2 = Number(details.longitude);
    if (!Number.isFinite(lat2) || !Number.isFinite(lon2)) return null;
    return {
      name: details.name,
      lat: lat2, lon: lon2,
      address: details.address_obj?.address_string || '',
      phone: details.phone || '',
      website: details.website || '',
      hours: (details.hours?.weekday_text || []).join('; '),
      cuisines: (details.cuisine || []).map((c) => c.name),
      priceLevel: priceFromTA(details.price_level),
      overview: '',
      sources: [{
        name: 'Tripadvisor',
        rating: details.rating != null && details.rating !== '' ? Number(details.rating) : null,
        count: Number(details.num_reviews) || 0,
        url: details.web_url || '',
      }],
      reviews: (reviews.data || []).map((rv) => ({
        author: rv.user?.username || 'Traveller',
        rating: rv.rating ?? null,
        text: [rv.title, rv.text].filter(Boolean).join(' — '),
        time: rv.published_date || '',
        source: 'Tripadvisor',
      })),
      menu: [],
    };
  }));
  return restaurants.filter(Boolean);
}

// ---------- static files ----------
async function serveStatic(req, res, pathname) {
  const rel = pathname === '/' ? 'index.html' : decodeURIComponent(pathname.slice(1));
  const file = path.resolve(ROOT, rel);
  if (!file.startsWith(ROOT + path.sep) || file.startsWith(path.join(ROOT, 'server') + path.sep) || file.includes(path.sep + '.git' + path.sep)) {
    res.writeHead(404).end('Not found');
    return;
  }
  try {
    const body = await readFile(file);
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
    res.end(body);
  } catch {
    res.writeHead(404).end('Not found');
  }
}

// ---------- router ----------
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    if (req.method !== 'GET') return sendJson(res, 405, { error: 'method not allowed' });

    if (url.pathname === '/api/menu') {
      const website = url.searchParams.get('url') || '';
      if (!website) return sendJson(res, 400, { available: false, message: 'No website given.' });
      try {
        const { items, checked } = await cached('menu-' + website, () => findMenu(website));
        if (!items.length) {
          return sendJson(res, 200, { available: true, found: false, items: [], checked, message: `No menu with prices was found on the website (checked ${checked.length} page${checked.length === 1 ? '' : 's'}).` });
        }
        return sendJson(res, 200, { available: true, found: true, items, checked, message: 'Extracted automatically from the restaurant website. Check prices with the restaurant.' });
      } catch (err) {
        return sendJson(res, 200, { available: true, found: false, items: [], checked: [], message: 'The website could not be read: ' + err.message });
      }
    }

    if (url.pathname === '/api/tripadvisor/search') {
      if (!TA_KEY) return sendJson(res, 503, { error: 'Tripadvisor is not configured on this server.' });
      const lat = Number(url.searchParams.get('lat')), lon = Number(url.searchParams.get('lon'));
      const radius = Math.min(Number(url.searchParams.get('radius')) || 5, 10);
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) return sendJson(res, 400, { error: 'lat and lon are required' });
      const restaurants = await cached(`ta-search-${lat.toFixed(3)}-${lon.toFixed(3)}-${radius}`, () => tripadvisorSearch(lat, lon, radius));
      return sendJson(res, 200, { restaurants });
    }

    if (url.pathname.startsWith('/api/')) return sendJson(res, 404, { error: 'unknown route' });
    return serveStatic(req, res, url.pathname);
  } catch (err) {
    return sendJson(res, 502, { error: err.message });
  }
});

server.listen(PORT, () => {
  console.log(`Restaurant Locator on http://localhost:${PORT}`);
  console.log(TA_KEY ? 'Tripadvisor: on' : 'Tripadvisor: off (set TRIPADVISOR_API_KEY)');
});
