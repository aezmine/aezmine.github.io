/**
 * VERCEL SERVERLESS FUNCTION: /api/visits
 *   POST  called by visit.js on each page view; stores it in the Firestore "visits" collection
 *   GET   returns the visits to the signed-in admin (?days=1..90)
 * Browsers never touch the collection directly: firestore.rules denies it, and this function
 * uses the service account in FIREBASE_SERVICE_ACCOUNT (the JSON key, set in Vercel).
 */
const crypto = require('node:crypto');
const dns = require('node:dns').promises;

const ADMIN_EMAIL = 'aezmine@gmail.com';
const API_KEY = process.env.FIREBASE_API_KEY || 'AIzaSyCiNN_0FVfV5908NNo7XC2DM9u0O6sb2bw';
const KEEP_DAYS = 90;
const MAX_ROWS = 2000;
const DAY = 86400000;
const BOTS = /bot\b|bot\/|crawl|spider|slurp|preview|facebookexternalhit|^whatsapp|telegram|headless|lighthouse|monitor|curl|wget|python|axios|node-fetch|go-http|okhttp|java\/|scan/i;

/* ── Firestore over REST ─────────────────────────────────── */
let cached = { token: '', until: 0 };
function account() {
    if (!process.env.FIREBASE_SERVICE_ACCOUNT) return null;
    return JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT);
}
async function accessToken(sa) {
    if (Date.now() < cached.until) return cached.token;
    const now = Math.floor(Date.now() / 1000);
    const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url');
    const unsigned = `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64({ iss: sa.client_email, scope: 'https://www.googleapis.com/auth/datastore', aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 })}`;
    const assertion = `${unsigned}.${crypto.sign('RSA-SHA256', Buffer.from(unsigned), sa.private_key).toString('base64url')}`;
    const r = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }) });
    if (!r.ok) throw new Error(`Google rejected the service account key (HTTP ${r.status})`);
    cached = { token: (await r.json()).access_token, until: Date.now() + 50 * 60000 };
    return cached.token;
}
async function db(sa, method, path, body) {
    const r = await fetch(`https://firestore.googleapis.com/v1/projects/${sa.project_id}/databases/(default)/documents${path}`, {
        method, headers: { Authorization: `Bearer ${await accessToken(sa)}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    if (!r.ok) throw Object.assign(new Error(`Firestore HTTP ${r.status}`), { status: r.status });
    return r.json();
}
const encode = v => Array.isArray(v) ? { arrayValue: { values: v.map(encode) } } : v instanceof Date ? { timestampValue: v.toISOString() } : typeof v === 'number' ? { integerValue: String(v) } : { stringValue: v };
const decode = v => v.arrayValue ? (v.arrayValue.values || []).map(decode) : v.integerValue !== undefined ? Number(v.integerValue) : v.timestampValue ?? v.stringValue ?? '';
const fields = o => ({ fields: Object.fromEntries(Object.entries(o).map(([k, v]) => [k, encode(v)])) });
const byTime = (op, date) => ({ fieldFilter: { field: { fieldPath: 'at' }, op, value: encode(date) } });

async function deleteOld(sa) {
    const found = await db(sa, 'POST', ':runQuery', { structuredQuery: { from: [{ collectionId: 'visits' }], select: { fields: [{ fieldPath: '__name__' }] }, where: byTime('LESS_THAN', new Date(Date.now() - KEEP_DAYS * DAY)), limit: 300 } });
    const writes = found.filter(x => x.document).map(x => ({ delete: x.document.name }));
    if (writes.length) await db(sa, 'POST', ':commit', { writes });
}

/* ── What a visit looks like ─────────────────────────────── */
const text = (v, max = 200) => String(v ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, max);
const place = v => { try { return text(decodeURIComponent(v || ''), 80); } catch { return text(v, 80); } };

function parseAgent(ua, hints) {
    const pick = list => { for (const [name, re] of list) { const m = ua.match(re); if (m) return m[1] ? `${name} ${m[1].replace(/_/g, '.')}` : name; } return ''; };
    const browser = pick([['LinkedIn app', /LinkedInApp/], ['Instagram app', /Instagram/], ['Facebook app', /FBA[NV]/], ['Edge', /Edg(?:e|A|iOS)?\/(\d+)/], ['Opera', /OPR\/(\d+)/], ['Samsung Internet', /SamsungBrowser\/(\d+)/], ['Firefox', /(?:Firefox|FxiOS)\/(\d+)/], ['Chrome', /(?:Chrome|CriOS)\/(\d+)/], ['Safari', /Version\/(\d+).*Safari/]]);
    let os = pick([['iOS', /(?:iPhone|CPU) OS (\d+(?:_\d+)?)/], ['Android', /Android (\d+)/], ['Windows', /Windows NT/], ['ChromeOS', /CrOS/], ['macOS', /Mac OS X/], ['Linux', /Linux/]]);
    const major = parseInt(hints.platformVersion, 10);
    // Browsers freeze these in the user agent; the hint has the real version
    if (os === 'Windows' && major) os = major >= 13 ? 'Windows 11' : 'Windows 10';
    if (os.startsWith('Android') && major) os = `Android ${major}`;
    else if (/Android 10; K\)/.test(ua)) os = 'Android';
    const device = /iPad|Tablet/.test(ua) || (/Android/.test(ua) && !/Mobile/.test(ua)) ? 'Tablet' : /Mobi|iPhone/.test(ua) ? 'Phone' : 'Computer';
    return { browser: browser || 'Unknown', os: os || 'Unknown', device, model: text(hints.model, 60) || (/iPhone|iPad/.exec(ua)?.[0] ?? '') };
}
async function hostname(ip) {
    try { return text((await new dns.Resolver({ timeout: 1200, tries: 1 }).reverse(ip))[0], 200); } catch { return ''; }
}

const recent = new Map(); // ip -> request times, to slow down floods
function tooMany(ip) {
    const now = Date.now(), times = (recent.get(ip) || []).filter(t => now - t < 60000);
    times.push(now);
    if (recent.size > 5000) recent.clear();
    recent.set(ip, times);
    return times.length > 40;
}

async function record(req, res) {
    const h = req.headers, ua = text(h['user-agent'], 400);
    const ip = text(h['x-real-ip'] || String(h['x-forwarded-for'] || '').split(',')[0], 45);
    let origin = ''; try { origin = new URL(h.origin).host; } catch { /* not a browser */ }
    if (origin !== h.host || !ua || BOTS.test(ua) || tooMany(ip)) return res.status(204).end();
    let b = req.body;
    if (typeof b === 'string') { if (b.length > 4000) return res.status(413).end(); b = JSON.parse(b); }
    if (!/^[0-9a-f-]{36}$/.test(b?.id || '')) return res.status(400).end();
    const sa = account();
    if (!sa) return res.status(204).end();

    if (b.update) {
        const actions = (Array.isArray(b.actions) ? b.actions : []).slice(0, 20).map(a => text(a, 60));
        const seconds = Math.min(86400, Math.max(0, Math.round(Number(b.seconds)) || 0));
        await db(sa, 'PATCH', `/visits/${b.id}?updateMask.fieldPaths=seconds&updateMask.fieldPaths=actions&currentDocument.exists=true`, fields({ seconds, actions }));
        return res.status(204).end();
    }
    await db(sa, 'POST', `/visits?documentId=${b.id}`, fields({
        at: new Date(), ip, hostname: await hostname(ip),
        country: text(h['x-vercel-ip-country'], 2), region: text(h['x-vercel-ip-country-region'], 10), city: place(h['x-vercel-ip-city']),
        network: h['x-vercel-ip-as-number'] ? `AS${text(h['x-vercel-ip-as-number'], 12)}` : '',
        ...parseAgent(ua, { model: b.model, platformVersion: b.platformVersion }), userAgent: ua,
        page: text(b.page, 100), referrer: text(b.referrer, 300), campaign: text(b.campaign, 100),
        language: text(b.language, 20), timezone: text(b.timezone, 50), screen: text(b.screen, 20),
        seconds: 0, actions: [],
    }));
    if (Math.random() < 0.02) await deleteOld(sa);
    return res.status(204).end();
}

async function list(req, res) {
    const idToken = (req.headers.authorization || '').replace(/^Bearer /, '');
    if (!idToken) return res.status(401).json({ error: 'Not signed in' });
    const who = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${API_KEY}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ idToken }) });
    if (!who.ok || (await who.json()).users?.[0]?.email !== ADMIN_EMAIL) return res.status(401).json({ error: 'Not signed in' });
    const sa = account();
    if (!sa) return res.status(501).json({ error: 'FIREBASE_SERVICE_ACCOUNT is not set in Vercel' });
    const days = Math.min(KEEP_DAYS, Math.max(1, Number(new URL(req.url, 'http://x').searchParams.get('days')) || 7));
    await deleteOld(sa);
    const found = await db(sa, 'POST', ':runQuery', { structuredQuery: { from: [{ collectionId: 'visits' }], where: byTime('GREATER_THAN_OR_EQUAL', new Date(Date.now() - days * DAY)), orderBy: [{ field: { fieldPath: 'at' }, direction: 'DESCENDING' }], limit: MAX_ROWS } });
    const visits = found.filter(x => x.document).map(x => Object.fromEntries(Object.entries(x.document.fields).map(([k, v]) => [k, decode(v)])));
    return res.status(200).json({ visits, capped: visits.length === MAX_ROWS });
}

module.exports = async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
        if (req.method === 'POST') return await record(req, res);
        if (req.method === 'GET') return await list(req, res);
        return res.status(405).end();
    } catch (e) {
        console.error('[visits]', e.message);
        return res.status(502).json({ error: e instanceof SyntaxError ? 'Invalid JSON (check FIREBASE_SERVICE_ACCOUNT)' : e.message });
    }
};
