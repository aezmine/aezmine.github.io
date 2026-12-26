/* Resume editor. Edits the data from resume.json and saves it to Firestore.
   scripts/pull.mjs copies the save back into resume.json during the GitHub build.
   Sign-in is checked by Firebase; firestore.rules only lets this account write. */
(function () {
    'use strict';
    const ADMIN_EMAIL = 'aezmine@gmail.com';
    const $ = id => document.getElementById(id);
    if (!window.firebase?.auth || !window.firebase?.firestore) {
        $('loading').textContent = 'Could not reach Firebase. Check your connection or ad blocker, then reload the page.';
        return;
    }

    /* ── What can be edited ─────────────────────────────────── */
    // type: text (default), area, number, tags (chips), rows (one line each), list (cards)
    const f = (key, label, type = 'text', more = {}) => ({ key, label, type, required: true, ...more });
    const opt = (key, label, type, more) => f(key, label, type, { required: false, ...more });
    const BOLD = 'Put **two stars** around words to make them bold.';
    const SECTIONS = [
        { title: 'Profile', fields: [
            f('name', 'Full name'), f('title', 'Headline'),
            f('intro', 'Introduction', 'area', { hint: `Top of the website. ${BOLD}` }),
            f('summary', 'Professional summary', 'area', { hint: `Website, ATS page and PDF. ${BOLD}` }),
            opt('searchDescription', 'Search description', 'area', { hint: 'Shown by Google and when your link is shared.' }),
            f('photo', 'Photo file', 'text', { hint: 'Path of an image in the GitHub repo.' })] },
        { title: 'Contact', path: 'contact', fields: [
            f('email', 'Email'), f('phone', 'Phone'), f('linkedin', 'LinkedIn'), f('github', 'GitHub'), f('website', 'Website'), f('location', 'Location')] },
        { title: 'Skills', fields: [
            f('skills', 'Skill groups', 'list', { noun: 'group', name: x => x.group, meta: x => `${x.items.length} skills`, fields: [f('group', 'Group name'), f('items', 'Skills', 'tags')] }),
            opt('highlightSkills', 'Highlighted skills', 'tags', { hint: 'Shown in colour on the website. Must match a skill above exactly.' })] },
        { title: 'Experience', fields: [
            f('experience', 'Work experience', 'list', { noun: 'job', name: x => x.role, meta: x => [x.company, x.date].filter(Boolean).join(' · '),
                fields: [f('role', 'Role'), f('company', 'Company'), f('date', 'Dates', 'text', { placeholder: 'Aug 2026 – Present' }), f('bullets', 'What you did', 'rows')] })] },
        { title: 'Projects', fields: [
            f('projects', 'Projects', 'list', { noun: 'project', name: x => x.name, meta: x => x.tech.join(', '),
                fields: [f('name', 'Project name'), opt('link', 'Link'), f('tech', 'Technologies', 'tags'), f('bullets', 'Highlights', 'rows')] })] },
        { title: 'Education', fields: [
            f('education', 'Education', 'list', { noun: 'school', name: x => x.school, meta: x => x.date,
                fields: [f('school', 'School'), f('degree', 'Qualification'), f('date', 'Dates'), opt('cgpa', 'CGPA'), opt('details', 'Details', 'rows'), opt('webOnlyDetails', 'Details shown on the website only', 'rows')] })] },
        { title: 'More', fields: [
            f('languages', 'Languages', 'rows'), f('strengths', 'Key strengths', 'rows'), f('availability', 'Availability', 'rows'),
            f('targetRoles', 'Target roles', 'rows', { hint: 'Used by the chatbot.' })] },
        { title: 'PDF', path: 'pdf', fields: [
            opt('maxBulletsPerJob', 'Points shown per job', 'number'),
            opt('maxBulletsPerProject', 'Points shown per project', 'number', { hint: 'Lower these if the PDF grows past one page.' }),
            opt('references', 'References', 'list', { noun: 'reference', name: x => x.name, meta: x => x.detail, fields: [f('name', 'Name'), opt('detail', 'Organisation'), opt('link', 'Link')] })] },
    ];
    SECTIONS.push({ title: 'Visitors', fields: [], render: box => window.renderVisitors(box, () => auth.currentUser.getIdToken()) });
    const isArray = type => ['tags', 'rows', 'list'].includes(type);
    const blank = fields => Object.fromEntries(fields.map(x => [x.key, isArray(x.type) ? [] : '']));

    /* ── State ──────────────────────────────────────────────── */
    firebase.initializeApp(window.getFirebaseConfig());
    const auth = firebase.auth();
    const doc = firebase.firestore().collection('portfolio_config').doc('resume');
    let data = null, dirty = false, current = 0, savedAt = 0, publishStarted = 0, ids = 0, leaving = false;
    const open = new WeakSet(); // expanded cards

    /* ── Small helpers ──────────────────────────────────────── */
    const el = (tag, props = {}, ...kids) => {
        const n = document.createElement(tag);
        for (const [k, v] of Object.entries(props)) k.includes('-') ? n.setAttribute(k, v) : (n[k] = v);
        n.append(...kids.filter(k => k != null));
        return n;
    };
    const button = (text, onclick, cls = 'btn btn-outline btn-sm', label) => el('button', { type: 'button', textContent: text, onclick, className: cls, ...(label ? { 'aria-label': label, title: label } : {}) });
    function status(text, kind = '') { $('status').textContent = text; $('status').className = `status ${kind}`; }
    function changed() { dirty = true; leaving = false; $('save').disabled = false; status('Unsaved changes', 'warn'); }
    let toastTimer;
    function toast(text, undo) {
        clearTimeout(toastTimer);
        $('toast').replaceChildren(text, ...(undo ? [button('Undo', () => { undo(); $('toast').hidden = true; }, 'link')] : []));
        $('toast').hidden = false;
        toastTimer = setTimeout(() => { $('toast').hidden = true; }, 7000);
    }
    const grow = t => { t.style.height = 'auto'; t.style.height = `${t.scrollHeight + 2}px`; };

    /* ── Field editors (they change `obj` directly) ─────────── */
    function field(def, obj) {
        if (isArray(def.type) && !obj[def.key]) obj[def.key] = [];
        const id = `f${++ids}`;
        const hint = def.hint && el('p', { className: 'hint', id: `${id}h`, textContent: def.hint });
        const box = el('div', { className: `field ${def.type}` });
        box.dataset.key = def.key;
        if (def.type === 'list') { box.append(...[hint, list(def, obj[def.key])].filter(Boolean)); return box; }
        const label = el('label', { htmlFor: id, textContent: def.label }, def.required ? null : el('span', { className: 'optional', textContent: ' optional' }));
        const make = { tags, rows }[def.type] || input;
        box.append(...[label, make(def, obj, id), hint].filter(Boolean));
        if (hint) box.querySelector(`#${id}`)?.setAttribute('aria-describedby', hint.id);
        return box;
    }
    function input(def, obj, id) {
        const area = def.type === 'area';
        const n = el(area ? 'textarea' : 'input', { id, value: obj[def.key] ?? '', placeholder: def.placeholder || '', ...(area ? { rows: 3 } : def.type === 'number' ? { type: 'number', min: 1, max: 20 } : {}) });
        n.oninput = () => { obj[def.key] = def.type === 'number' ? Number(n.value) || 1 : n.value; if (area) grow(n); changed(); };
        return n;
    }
    function tags(def, obj, id) {
        const items = obj[def.key], box = el('div', { className: 'chips' });
        const entry = el('input', { id, placeholder: 'Type and press Enter' });
        const add = () => {
            const found = entry.value.split(',').map(s => s.trim()).filter(s => s && !items.includes(s));
            entry.value = '';
            if (found.length) { items.push(...found); changed(); draw(); }
        };
        entry.onkeydown = e => {
            if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); add(); entry.focus(); }
            else if (e.key === 'Backspace' && !entry.value && items.length) { items.pop(); changed(); draw(); entry.focus(); }
        };
        entry.onblur = add;
        let from = -1;
        const draw = () => {
            [...box.querySelectorAll('.chip')].forEach(c => c.remove());
            items.forEach((t, i) => entry.before(el('span', {
                className: 'chip', draggable: true, title: 'Drag to reorder', textContent: t,
                ondragstart: e => { from = i; e.dataTransfer.setData('text/plain', ''); },
                ondragover: e => { if (from >= 0) e.preventDefault(); },
                ondrop: e => { e.preventDefault(); if (from < 0) return; items.splice(i, 0, items.splice(from, 1)[0]); from = -1; changed(); draw(); },
                ondragend: () => { from = -1; },
            }, button('×', () => { items.splice(i, 1); changed(); draw(); entry.focus(); }, 'chip-x', `Remove ${t}`))));
        };
        box.append(entry);
        box.onclick = e => { if (e.target === box) entry.focus(); };
        draw();
        return box;
    }
    function rows(def, obj, id) {
        const items = obj[def.key], box = el('div', { className: 'rows' });
        const draw = focus => {
            box.replaceChildren(...items.map((text, i) => {
                const n = el('textarea', { rows: 1, value: text, 'aria-label': `${def.label} ${i + 1}`, ...(i ? {} : { id }) });
                n.oninput = () => { items[i] = n.value.replace(/\n/g, ' '); grow(n); changed(); };
                n.onkeydown = e => {
                    if (e.key === 'Enter') { e.preventDefault(); items.splice(i + 1, 0, ''); changed(); draw(i + 1); }
                    else if (e.key === 'Backspace' && !n.value) { e.preventDefault(); items.splice(i, 1); changed(); draw(Math.max(0, i - 1)); }
                };
                return el('div', { className: 'row' }, n,
                    button('↑', () => { if (i) { items.splice(i - 1, 0, items.splice(i, 1)[0]); changed(); draw(i - 1); } }, 'icon', 'Move up'),
                    button('×', () => { items.splice(i, 1); changed(); draw(); toast('Line removed.', () => { items.splice(i, 0, text); changed(); draw(); }); }, 'icon', 'Remove line'));
            }), button('+ Add line', () => { items.push(''); changed(); draw(items.length - 1); }, 'link'));
            box.querySelectorAll('textarea').forEach(grow);
            if (focus != null) box.querySelectorAll('textarea')[focus]?.focus();
        };
        draw();
        return box;
    }
    function list(def, items) {
        const box = el('div', { className: 'cards' });
        const draw = () => {
            box.replaceChildren(...items.map((item, i) => {
                const title = el('strong'), meta = el('span', { className: 'meta' });
                const heading = () => { title.textContent = def.name(item) || `New ${def.noun}`; meta.textContent = def.meta(item); };
                heading();
                const body = el('div', { className: 'card-body', hidden: !open.has(item) }, ...def.fields.map(x => field(x, item)));
                body.addEventListener('input', heading);
                body.addEventListener('focusout', heading);
                const toggle = el('button', { type: 'button', className: 'card-toggle', 'aria-expanded': String(open.has(item)) }, title, meta);
                toggle.onclick = () => {
                    body.hidden = !body.hidden;
                    body.hidden ? open.delete(item) : open.add(item);
                    toggle.setAttribute('aria-expanded', String(!body.hidden));
                    body.querySelectorAll('textarea').forEach(grow);
                };
                const move = by => { if (items[i + by]) { items.splice(i + by, 0, items.splice(i, 1)[0]); changed(); draw(); box.children[i + by + 1].querySelector('.card-toggle').focus(); } };
                return el('div', { className: 'card' }, el('div', { className: 'card-head' }, toggle,
                    button('↑', () => move(-1), 'icon', 'Move up'), button('↓', () => move(1), 'icon', 'Move down'),
                    button('×', () => { items.splice(i, 1); changed(); draw(); toast(`${def.name(item) || `New ${def.noun}`} removed.`, () => { items.splice(i, 0, item); changed(); draw(); }); }, 'icon danger', `Remove ${def.noun}`)), body);
            }), button(`+ Add ${def.noun}`, () => {
                const item = blank(def.fields);
                items.unshift(item); open.add(item); changed(); draw();
                box.querySelector('.card input')?.focus();
            }));
            box.prepend(box.lastChild); // new entries go first, so the button sits on top
            box.querySelectorAll('textarea').forEach(grow);
        };
        draw();
        // The add button is child 0, so cards start at 1
        const cardsAt = i => box.querySelectorAll(':scope > .card')[i];
        box.reveal = i => { open.add(items[i]); draw(); return cardsAt(i); };
        return box;
    }

    /* ── Sections ───────────────────────────────────────────── */
    function show(i) {
        current = i;
        const s = SECTIONS[i];
        const obj = s.path ? (data[s.path] ??= {}) : data;
        if (s.render) s.render($('form'));
        else $('form').replaceChildren(el('h1', { textContent: s.title }), ...s.fields.map(x => field(x, obj)));
        $('form').querySelectorAll('textarea').forEach(grow);
        $('sections').replaceChildren(...SECTIONS.map((x, k) => {
            const b = button(x.title, () => { show(k); scrollTo(0, 0); }, 'section-link');
            if (k === i) b.setAttribute('aria-current', 'true');
            return b;
        }));
    }

    /* ── Check and tidy before saving ───────────────────────── */
    const tidy = v => typeof v === 'string' ? v.trim()
        : Array.isArray(v) ? v.map(tidy).filter(x => x !== '')
        : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, tidy(x)])) : v;
    function firstProblem(clean) {
        for (const [section, s] of SECTIONS.entries()) {
            const obj = (s.path ? clean[s.path] : clean) || {};
            for (const def of s.fields) {
                const v = obj[def.key];
                if (def.required && !v?.length) return { section, def };
                if (def.type === 'list') for (const [item, x] of (v || []).entries())
                    for (const sub of def.fields) if (sub.required && !x[sub.key]?.length) return { section, def, item, sub };
            }
        }
        return null;
    }
    function pointTo(p) {
        show(p.section);
        let box = $('form').querySelector(`[data-key="${p.def.key}"]`);
        if (p.sub) box = box.querySelector('.cards').reveal(p.item).querySelector(`[data-key="${p.sub.key}"]`);
        box.classList.add('invalid');
        box.append(el('p', { className: 'error', textContent: `${(p.sub || p.def).label} can’t be empty.` }));
        box.scrollIntoView({ block: 'center' });
        box.querySelector('input, textarea, button')?.focus({ preventScroll: true });
        status('Not saved: something is missing', 'bad');
    }

    async function save() {
        if (!data || !dirty || $('save').disabled) return;
        document.activeElement?.blur(); // commits a half-typed skill
        const clean = tidy(data);
        delete clean.lastDatabaseSave;
        const p = firstProblem(clean);
        if (p) return pointTo(p);
        const sent = JSON.stringify(data);
        $('save').disabled = true;
        status('Saving…');
        try {
            const now = Date.now();
            await doc.set({ json: JSON.stringify(clean), savedAt: now });
            savedAt = now;
            dirty = JSON.stringify(data) !== sent; // typed while saving
            if (dirty) changed();
            publish();
        } catch (e) {
            changed();
            status('Not saved', 'bad');
            toast(e.code === 'permission-denied' ? 'The database refused the save. Sign out and in again.' : `Could not save: ${e.message}`);
        }
    }
    function published(yes) {
        $('publish').hidden = yes;
        if (yes) publishStarted = 0;
        if (!dirty) status(yes ? 'Published' : 'Saved', 'good');
    }
    function notice(text, { retry = false, link = false } = {}) {
        $('publish-text').textContent = text;
        $('publish-now').hidden = !retry;
        $('publish-link').hidden = !link;
    }
    // Asks /api/publish to start the GitHub build
    async function publish() {
        published(false);
        notice('Saved. Starting to publish…');
        try {
            const idToken = await auth.currentUser.getIdToken();
            const res = await fetch('/api/publish', { method: 'POST', headers: { Authorization: `Bearer ${idToken}` } });
            if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `HTTP ${res.status}`);
            publishStarted = Date.now();
            notice('Publishing your website, ATS page, chatbot and PDF. This usually takes 1–2 minutes.');
        } catch (e) {
            publishStarted = 0;
            notice(`Saved, but not published yet: ${e.message}.`, { retry: true, link: true });
        }
    }
    $('publish-now').onclick = publish;
    const fetchLive = async () => {
        const res = await fetch('resume.json', { cache: 'no-store' });
        if (!res.ok) throw new Error(`resume.json: HTTP ${res.status}`);
        return res.json();
    };
    setInterval(async () => {
        if (!data || $('publish').hidden) return;
        try { if (((await fetchLive()).lastDatabaseSave || 0) >= savedAt) return published(true); } catch { /* try again later */ }
        if (publishStarted && Date.now() - publishStarted > 5 * 60000) {
            publishStarted = 0;
            notice('Publishing is taking longer than usual. Check the build on GitHub, or try again.', { retry: true, link: true });
        }
    }, 10000);

    async function load() {
        status('Loading…');
        const live = await fetchLive();
        const saved = (await doc.get()).data();
        // A save that has not been published yet is newer than resume.json
        const pending = !!saved && saved.savedAt > (live.lastDatabaseSave || 0);
        data = pending ? JSON.parse(saved.json) : live;
        savedAt = saved ? saved.savedAt : 0;
        dirty = false;
        $('save').disabled = true;
        show(current);
        published(!pending);
        if (pending) notice('Your last save is not on the website yet.', { retry: true });
    }

    /* ── Events ─────────────────────────────────────────────── */
    $('save').onclick = save;
    document.addEventListener('keydown', e => {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's' && data) { e.preventDefault(); save(); }
    });
    $('reveal').onclick = () => {
        const showing = $('password').type === 'text';
        $('password').type = showing ? 'password' : 'text';
        $('reveal').textContent = showing ? 'Show' : 'Hide';
        $('reveal').setAttribute('aria-pressed', String(!showing));
    };
    $('login').onsubmit = async e => {
        e.preventDefault();
        $('login-error').textContent = '';
        $('signin').disabled = true;
        $('signin').textContent = 'Signing in…';
        try { await auth.signInWithEmailAndPassword(ADMIN_EMAIL, $('password').value); $('password').value = ''; }
        catch (err) {
            $('login-error').textContent = { 'auth/too-many-requests': 'Too many attempts. Try again later.', 'auth/network-request-failed': 'No connection. Try again.' }[err.code] || 'Sign-in failed. Check the password.';
            $('password').select();
        }
        $('signin').disabled = false;
        $('signin').textContent = 'Sign in';
    };
    $('logout').onclick = () => {
        if (dirty && !leaving) { leaving = true; toast('You have unsaved changes. Press Sign out again to leave without saving.'); return; }
        auth.signOut();
    };
    window.addEventListener('beforeunload', e => { if (dirty) e.preventDefault(); });

    auth.onAuthStateChanged(user => {
        const ok = !!user && user.email === ADMIN_EMAIL;
        $('loading').hidden = true;
        $('login').hidden = ok;
        $('editor').hidden = $('actions').hidden = !ok;
        // Your own visits from this browser are not counted
        if (ok) try { localStorage.setItem('skipAnalytics', '1'); } catch { /* storage blocked */ }
        if (ok) load().catch(e => { status('Could not load', 'bad'); toast(e.message); });
        else { data = null; dirty = leaving = false; $('form').replaceChildren(); $('password').focus(); }
    });
})();
