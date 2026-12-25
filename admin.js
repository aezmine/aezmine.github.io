/* Resume editor. Builds a form from resume.json and saves it to Firestore.
   scripts/pull.mjs copies the save back into resume.json during the GitHub build.
   Sign-in is checked by Firebase; firestore.rules only lets this account write. */
(function () {
    'use strict';
    const ADMIN_EMAIL = 'mengcb@gmail.com';
    const $ = id => document.getElementById(id);

    // Entries added with "+ Add" start with these fields
    const BLANK = {
        skills: { group: '', items: [] },
        experience: { role: '', company: '', date: '', bullets: [] },
        projects: { name: '', link: '', tech: [], bullets: [] },
        education: { school: '', degree: '', date: '', cgpa: '', details: [], webOnlyDetails: [] },
        references: { name: '', detail: '', link: '' },
    };

    firebase.initializeApp(window.getFirebaseConfig());
    const auth = firebase.auth();
    const doc = firebase.firestore().collection('portfolio_config').doc('resume');
    let collect = null, dirty = false;

    const el = (tag, props, ...kids) => {
        const n = Object.assign(document.createElement(tag), props);
        n.append(...kids);
        return n;
    };
    const label = key => key.replace(/([A-Z])/g, ' $1').replace(/^./, c => c.toUpperCase());
    const button = (text, title, onclick) => el('button', { type: 'button', textContent: text, title, ariaLabel: title, onclick });
    const status = text => { $('status').textContent = text; };
    const touched = () => { dirty = true; status('Unsaved changes'); };

    // Each builder returns { node, get }; get() reads the current value back.
    function build(key, value) {
        if (Array.isArray(value)) return (BLANK[key] ? cards : lines)(key, value);
        if (value && typeof value === 'object') return group(key, value);
        if (typeof value === 'number') {
            const input = el('input', { type: 'number', min: 1, value });
            return { node: el('label', {}, label(key), input), get: () => Number(input.value) || value };
        }
        const input = value.length > 90 ? el('textarea', { rows: 5, value }) : el('input', { value });
        return { node: el('label', {}, label(key), input), get: () => input.value.trim() };
    }
    function lines(key, value) {
        const input = el('textarea', { rows: Math.max(3, value.length + 1), value: value.join('\n') });
        return { node: el('label', {}, `${label(key)} (one per line)`, input), get: () => input.value.split('\n').map(s => s.trim()).filter(Boolean) };
    }
    function group(key, value) {
        const parts = Object.entries(value).filter(([k]) => k !== 'lastDatabaseSave').map(([k, v]) => [k, build(k, v)]);
        const node = el('fieldset', {}, ...(key ? [el('legend', { textContent: label(key) })] : []), ...parts.map(([, p]) => p.node));
        return { node, get: () => Object.fromEntries(parts.map(([k, p]) => [k, p.get()])) };
    }
    function cards(key, value) {
        const list = el('div');
        const getters = new Map();
        const add = item => {
            const g = group('', { ...BLANK[key], ...item });
            const card = el('div', { className: 'card' }, el('div', { className: 'tools' },
                button('↑', 'Move up', () => { if (card.previousSibling) { card.previousSibling.before(card); touched(); } }),
                button('↓', 'Move down', () => { if (card.nextSibling) { card.nextSibling.after(card); touched(); } }),
                button('Remove', 'Remove entry', () => { card.remove(); touched(); })), g.node);
            getters.set(card, g.get);
            list.append(card);
        };
        value.forEach(add);
        return {
            node: el('fieldset', {}, el('legend', { textContent: label(key) }), list, button('+ Add', `Add to ${label(key)}`, () => { add({}); touched(); })),
            get: () => [...list.children].map(card => getters.get(card)()),
        };
    }

    async function load() {
        status('Loading…');
        const res = await fetch('resume.json', { cache: 'no-store' });
        if (!res.ok) throw new Error(`resume.json: HTTP ${res.status}`);
        let data = await res.json();
        const saved = (await doc.get()).data();
        // A save that has not been published yet is newer than resume.json
        const pending = saved && saved.savedAt > (data.lastDatabaseSave || 0);
        if (pending) data = JSON.parse(saved.json);
        const form = group('', data);
        collect = form.get;
        $('form').replaceChildren(form.node);
        dirty = false;
        status(pending ? 'Saved, waiting to be published' : 'Up to date');
    }

    function problem(d) {
        const required = { skills: ['group', 'items'], experience: ['role', 'company', 'date', 'bullets'], projects: ['name', 'tech', 'bullets'], education: ['school', 'degree', 'date'] };
        for (const k of ['name', 'title', 'photo', 'intro', 'summary', 'languages', 'strengths', 'availability', 'targetRoles', ...Object.keys(required)])
            if (!d[k].length) return `${label(k)} is empty`;
        for (const [k, v] of Object.entries(d.contact)) if (!v) return `Contact: ${label(k)} is empty`;
        for (const [k, fields] of Object.entries(required))
            for (const [i, x] of d[k].entries())
                for (const f of fields) if (!x[f].length) return `${label(k)} #${i + 1}: ${label(f)} is empty`;
        return '';
    }

    $('save').onclick = async () => {
        if (!collect) return;
        const data = collect(), bad = problem(data);
        if (bad) return status(`Not saved: ${bad}`);
        $('save').disabled = true;
        status('Saving…');
        try {
            await doc.set({ json: JSON.stringify(data), savedAt: Date.now() });
            dirty = false;
            status('Saved, waiting to be published');
        } catch (e) { status(`Not saved: ${e.message}`); }
        $('save').disabled = false;
    };
    $('login').onsubmit = async e => {
        e.preventDefault();
        $('login-error').textContent = '';
        try { await auth.signInWithEmailAndPassword(ADMIN_EMAIL, $('password').value); }
        catch (err) { $('login-error').textContent = err.code === 'auth/too-many-requests' ? 'Too many attempts. Try again later.' : err.code === 'auth/network-request-failed' ? 'No connection. Try again.' : 'Sign-in failed. Check the password.'; }
        $('password').value = '';
    };
    $('logout').onclick = () => auth.signOut();
    $('form').addEventListener('input', touched);
    window.addEventListener('beforeunload', e => { if (dirty) e.preventDefault(); });

    auth.onAuthStateChanged(user => {
        const ok = !!user && user.email === ADMIN_EMAIL;
        $('login').hidden = ok;
        $('editor').hidden = !ok;
        if (ok) load().catch(e => status(`Could not load: ${e.message}`));
        else { collect = null; dirty = false; $('form').replaceChildren(); }
    });
})();
