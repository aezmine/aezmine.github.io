/**
 * VERCEL SERVERLESS FUNCTION: POST /api/publish
 * Called by the admin page after a save. Starts the GitHub build that copies the
 * database into the site and PDF. Needs GITHUB_PUBLISH_TOKEN in Vercel: a fine-grained
 * token for this one repository with "Actions: Read and write".
 */
const ADMIN_EMAIL = 'aezmine@gmail.com';
const API_KEY = process.env.FIREBASE_API_KEY || 'AIzaSyCiNN_0FVfV5908NNo7XC2DM9u0O6sb2bw';
const DISPATCH = 'https://api.github.com/repos/aezmine/aezmine.github.io/actions/workflows/build-resume.yml/dispatches';

module.exports = async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' });
    try {
        // Only the signed-in admin may start a build
        const idToken = (req.headers.authorization || '').replace(/^Bearer /, '');
        if (!idToken) return res.status(401).json({ error: 'Not signed in' });
        const who = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${API_KEY}`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ idToken }),
        });
        const user = who.ok ? (await who.json()).users?.[0] : null;
        if (user?.email !== ADMIN_EMAIL) return res.status(401).json({ error: 'Not signed in' });

        const token = process.env.GITHUB_PUBLISH_TOKEN;
        if (!token) return res.status(501).json({ error: 'GITHUB_PUBLISH_TOKEN is not set in Vercel' });
        const r = await fetch(DISPATCH, {
            method: 'POST',
            headers: { Authorization: `Bearer ${token.trim()}`, Accept: 'application/vnd.github+json', 'User-Agent': 'resume-publish' },
            body: JSON.stringify({ ref: 'main' }),
        });
        if (!r.ok) return res.status(502).json({ error: `GitHub refused the token (HTTP ${r.status}). It may have expired.` });
        return res.status(202).json({ ok: true });
    } catch {
        return res.status(502).json({ error: 'Could not reach GitHub' });
    }
};
