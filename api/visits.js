/**
 * VERCEL SERVERLESS FUNCTION: /api/visits
 *   POST    called by visit.js on each page view; stores it in the Firestore "visits" collection
 *   GET     (admin) visits and links: ?days=1..90, or ?since=<time> for only the visits that changed
 *   PUT     (admin) creates a personal link { label }, kept in the "links" collection
 *   DELETE  (admin) removes a personal link: ?link=<code>
 * Browsers never touch the collections directly: firestore.rules denies it, and this function
 * uses the service account in FIREBASE_SERVICE_ACCOUNT (the JSON key, set in Vercel).
 * Optional phone alerts: set TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID in Vercel.
 */
const crypto = require('node:crypto');
const dns = require('node:dns').promises;
const Interest = require('../interest.js');

const ADMIN_EMAIL = 'aezmine@gmail.com';
const API_KEY = process.env.FIREBASE_API_KEY || 'AIzaSyCiNN_0FVfV5908NNo7XC2DM9u0O6sb2bw';
const KEEP_DAYS = 90;
const MAX_ROWS = 2000;
const DAY = 86400000;
const SECTIONS = ['summary', 'skills', 'experience', 'projects', 'education', 'additional'];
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
const encode = v => Array.isArray(v) ? { arrayValue: { values: v.map(encode) } } : v instanceof Date ? { timestampValue: v.toISOString() }
    : typeof v === 'number' ? { integerValue: String(v) } : typeof v === 'object' ? { mapValue: fields(v) } : { stringValue: v };
const decode = v => v.arrayValue ? (v.arrayValue.values || []).map(decode) : v.mapValue ? decodeAll(v.mapValue.fields)
    : v.integerValue !== undefined ? Number(v.integerValue) : v.timestampValue ?? v.stringValue ?? '';
const decodeAll = f => Object.fromEntries(Object.entries(f || {}).map(([k, v]) => [k, decode(v)]));
const fields = o => ({ fields: Object.fromEntries(Object.entries(o).map(([k, v]) => [k, encode(v)])) });
const row = d => ({ id: d.name.split('/').pop(), ...decodeAll(d.fields) });
const where = (field, op, value) => ({ fieldFilter: { field: { fieldPath: field }, op, value: encode(value) } });
async function query(sa, q) {
    const found = await db(sa, 'POST', ':runQuery', { structuredQuery: { from: [{ collectionId: 'visits' }], ...q } });
    return found.filter(x => x.document).map(x => row(x.document));
}

async function deleteOld(sa) {
    const found = await db(sa, 'POST', ':runQuery', { structuredQuery: { from: [{ collectionId: 'visits' }], select: { fields: [{ fieldPath: '__name__' }] }, where: where('at', 'LESS_THAN', new Date(Date.now() - KEEP_DAYS * DAY)), limit: 300 } });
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
// Who runs the visitor's network, from Team Cymru's public DNS list. Only the network number is sent, not the IP.
const orgs = new Map();
async function organisation(asn) {
    if (!/^\d+$/.test(asn)) return '';
    if (!orgs.has(asn)) try {
        const answer = (await new dns.Resolver({ timeout: 1200, tries: 1 }).resolveTxt(`AS${asn}.asn.cymru.com`))[0].join('');
        // "4788 | MY | apnic | 1996-10-20 | TTSSB-MY - TM TECHNOLOGY SERVICES SDN. BHD., MY"
        orgs.set(asn, text(answer.split('|').slice(4).join('|').replace(/, [A-Z]{2}$/, '').replace(/^\s*\S+ - /, ''), 80));
    } catch { return ''; }
    return orgs.get(asn);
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
        const whole = (n, max) => Math.min(max, Math.max(0, Math.round(Number(n)) || 0));
        const sections = Object.fromEntries(SECTIONS.filter(k => b.sections?.[k]).map(k => [k, whole(b.sections[k], 86400)]));
        const change = { seconds: whole(b.seconds, 86400), scroll: whole(b.scroll, 100), actions, sections, seen: new Date() };
        const mask = Object.keys(change).map(k => `updateMask.fieldPaths=${k}`).join('&');
        const saved = await db(sa, 'PATCH', `/visits/${b.id}?${mask}&currentDocument.exists=true`, fields(change));
        await phoneAlert(sa, row(saved)).catch(e => console.error('[visits] alert:', e.message));
        return res.status(204).end();
    }
    const now = new Date(), asn = text(h['x-vercel-ip-as-number'], 12);
    const [name, org] = await Promise.all([hostname(ip), organisation(asn)]);
    await db(sa, 'POST', `/visits?documentId=${b.id}`, fields({
        at: now, seen: now, ip, hostname: name, network: asn ? `AS${asn}` : '', org,
        country: text(h['x-vercel-ip-country'], 2), region: text(h['x-vercel-ip-country-region'], 10), city: place(h['x-vercel-ip-city']),
        ...parseAgent(ua, { model: b.model, platformVersion: b.platformVersion }), userAgent: ua,
        page: text(b.page, 100), referrer: text(b.referrer, 300), campaign: text(b.campaign, 100),
        language: text(b.language, 20), timezone: text(b.timezone, 50), screen: text(b.screen, 20),
        seconds: 0, scroll: 0, actions: [], sections: {},
    }));
    if (Math.random() < 0.02) await deleteOld(sa);
    return res.status(204).end();
}

/* ── Optional Telegram alert when someone reaches High interest (once a day per person) ── */
async function phoneAlert(sa, visit) {
    const { TELEGRAM_BOT_TOKEN: bot, TELEGRAM_CHAT_ID: chat } = process.env;
    if (!bot || !chat || visit.alerted) return;
    const key = Interest.personKey(visit);
    const visits = (await query(sa, { where: where('ip', 'EQUAL', visit.ip), limit: 200 }))
        .filter(v => Interest.personKey(v) === key).sort((a, b) => new Date(a.at) - new Date(b.at));
    if (visits.some(v => v.alerted && Date.now() - v.alerted < DAY)) return;
    const { score, level, reasons } = Interest.score(visits);
    if (level !== 'High') return;
    await db(sa, 'PATCH', `/visits/${visit.id}?updateMask.fieldPaths=alerted&currentDocument.exists=true`, fields({ alerted: Date.now() }));
    const code = visits.map(v => v.campaign).find(c => Interest.LINK.test(c));
    const link = code ? await db(sa, 'GET', `/links/${code}`).then(row, () => null) : null;
    const who = link ? `your link for ${link.label}` : Interest.networkKind(visit) === 'organisation' ? visit.org : [visit.city, visit.country].filter(Boolean).join(', ') || 'unknown location';
    const message = [`Someone looks interested in your resume (${score}/100)`, `From: ${who}`, '', ...reasons.filter(r => r.points > 0).map(r => `• ${r.text}`)].join('\n');
    const r = await fetch(`https://api.telegram.org/bot${bot}/sendMessage`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ chat_id: chat, text: message }) });
    if (!r.ok) throw new Error(`Telegram HTTP ${r.status}`);
}

/* ── Admin only ──────────────────────────────────────────── */
async function admin(req, res) {
    const idToken = (req.headers.authorization || '').replace(/^Bearer /, '');
    if (!idToken) return res.status(401).json({ error: 'Not signed in' });
    const who = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${API_KEY}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ idToken }) });
    if (!who.ok || (await who.json()).users?.[0]?.email !== ADMIN_EMAIL) return res.status(401).json({ error: 'Not signed in' });
    const sa = account();
    if (!sa) return res.status(501).json({ error: 'FIREBASE_SERVICE_ACCOUNT is not set in Vercel' });
    const params = new URL(req.url, 'http://x').searchParams;

    if (req.method === 'PUT') {
        const label = text((typeof req.body === 'string' ? JSON.parse(req.body) : req.body)?.label, 80);
        if (!label) return res.status(400).json({ error: 'Type a name for the link' });
        const pick = (chars, n) => Array.from({ length: n }, () => chars[crypto.randomInt(chars.length)]).join('');
        const code = pick('abcdefghjkmnpqrstuvwxyz', 4) + pick('23456789', 2); // matches Interest.LINK
        return res.status(200).json({ link: row(await db(sa, 'POST', `/links?documentId=${code}`, fields({ label, made: new Date() }))) });
    }
    if (req.method === 'DELETE') {
        const code = params.get('link') || '';
        if (!Interest.LINK.test(code)) return res.status(400).json({ error: 'Unknown link' });
        await db(sa, 'DELETE', `/links/${code}`);
        return res.status(200).json({ ok: true });
    }

    const now = new Date(), since = new Date(params.get('since') || NaN);
    // The open dashboard asks for changes every few seconds. Reading only those stays inside Firestore's free quota.
    if (!isNaN(since)) return res.status(200).json({ now, visits: await query(sa, { where: where('seen', 'GREATER_THAN_OR_EQUAL', since), limit: 300 }) });
    const days = Math.min(KEEP_DAYS, Math.max(1, Number(params.get('days')) || 7));
    const [visits, links] = await Promise.all([
        query(sa, { where: where('at', 'GREATER_THAN_OR_EQUAL', new Date(Date.now() - days * DAY)), orderBy: [{ field: { fieldPath: 'at' }, direction: 'DESCENDING' }], limit: MAX_ROWS }),
        db(sa, 'GET', '/links?pageSize=300'),
        deleteOld(sa),
    ]);
    return res.status(200).json({ now, visits, links: (links.documents || []).map(row), capped: visits.length === MAX_ROWS });
}

module.exports = async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
        if (req.method === 'POST') return await record(req, res);
        if (['GET', 'PUT', 'DELETE'].includes(req.method)) return await admin(req, res);
        return res.status(405).end();
    } catch (e) {
        console.error('[visits]', e.message);
        return res.status(502).json({ error: e instanceof SyntaxError ? 'Invalid JSON (check FIREBASE_SERVICE_ACCOUNT)' : e.message });
    }
};
