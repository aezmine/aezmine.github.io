/* Sends one record per page view to /api/visits, then short updates while the page is being read.
   No cookies, nothing stored on the visitor's device, and no permission prompts.
   IP, country and browser are read by the server from the request itself. */
(async function () {
    'use strict';
    try { if (localStorage.getItem('skipAnalytics')) return; } catch { /* storage blocked */ }
    if (navigator.webdriver || !crypto.randomUUID) return;

    const id = crypto.randomUUID(), actions = [], sections = {};
    const send = body => navigator.sendBeacon('/api/visits', new Blob([JSON.stringify({ id, ...body })], { type: 'application/json' }));
    let seconds = 0, sent = 0, scroll = 0, lastInput = Date.now();
    const update = () => { sent = seconds; send({ update: true, seconds, actions, sections, scroll }); };

    // Count a second only while the page is visible and the visitor has done something in the last minute
    for (const type of ['scroll', 'pointermove', 'pointerdown', 'keydown', 'touchstart']) addEventListener(type, () => { lastInput = Date.now(); }, { passive: true });
    const parts = [...document.querySelectorAll('main section.section[id]')];
    setInterval(() => {
        if (document.hidden || Date.now() - lastInput > 60000) return;
        seconds++;
        scroll = Math.max(scroll, Math.min(100, Math.round((scrollY + innerHeight) / document.documentElement.scrollHeight * 100)));
        let best = '', most = innerHeight * 0.25; // the section filling most of the screen is the one being read
        for (const s of parts) {
            const r = s.getBoundingClientRect(), shown = Math.min(r.bottom, innerHeight) - Math.max(r.top, 0);
            if (shown > most) { most = shown; best = s.id; }
        }
        if (best) sections[best] = (sections[best] || 0) + 1;
        if (seconds - sent >= 20 && seconds < 1800) update();
    }, 1000);
    document.addEventListener('visibilitychange', () => { if (document.hidden) update(); });

    const did = what => { if (!actions.includes(what)) { actions.push(what); update(); } };
    document.addEventListener('click', e => {
        const a = e.target.closest?.('a[href]');
        if (!a) return;
        const href = a.getAttribute('href');
        if (href.endsWith('.pdf')) did(a.hasAttribute('download') ? 'Downloaded PDF' : 'Opened PDF');
        else if (href === 'ats.html') did('Opened ATS page');
        else if (href.startsWith('mailto:')) did('Clicked email');
        else if (href.startsWith('tel:')) did('Clicked phone');
        else if (/linkedin\.com/.test(href)) did('Clicked LinkedIn');
        else if (/github\.com/.test(href)) did('Clicked GitHub');
    });
    // Only that contact details were copied, never the text itself
    document.addEventListener('copy', () => { if (/@|\+?\d[\d\s-]{7,}/.test(String(getSelection()))) did('Copied contact details'); });
    addEventListener('beforeprint', () => did('Printed page'));
    addEventListener('chat-question', () => did('Asked the chatbot'));

    let hints = {};
    try { hints = await navigator.userAgentData.getHighEntropyValues(['model', 'platformVersion']); } catch { /* Safari, Firefox */ }
    const q = new URLSearchParams(location.search);
    send({
        page: location.pathname, referrer: document.referrer, campaign: q.get('utm_source') || q.get('ref') || '',
        language: navigator.language, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        screen: `${screen.width}×${screen.height}`, model: hints.model, platformVersion: hints.platformVersion,
    });
})();
