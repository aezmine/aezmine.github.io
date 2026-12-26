/* Sends one record per page view to /api/visits. No cookies and no permission prompts.
   IP, country and browser are read by the server from the request itself. */
(async function () {
    'use strict';
    try { if (localStorage.getItem('skipAnalytics')) return; } catch { /* storage blocked */ }
    if (navigator.webdriver || !crypto.randomUUID) return;

    const id = crypto.randomUUID(), actions = [];
    const send = body => navigator.sendBeacon('/api/visits', new Blob([JSON.stringify({ id, ...body })], { type: 'application/json' }));

    let seconds = 0, since = document.hidden ? 0 : Date.now();
    const update = () => {
        if (since) { seconds += (Date.now() - since) / 1000; since = document.hidden ? 0 : Date.now(); }
        send({ update: true, seconds: Math.round(seconds), actions });
    };
    document.addEventListener('visibilitychange', () => { document.hidden ? update() : (since = Date.now()); });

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
    window.addEventListener('beforeprint', () => did('Printed page'));

    let hints = {};
    try { hints = await navigator.userAgentData.getHighEntropyValues(['model', 'platformVersion']); } catch { /* Safari, Firefox */ }
    const q = new URLSearchParams(location.search);
    send({
        page: location.pathname, referrer: document.referrer, campaign: q.get('utm_source') || q.get('ref') || '',
        language: navigator.language, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        screen: `${screen.width}×${screen.height}`, model: hints.model, platformVersion: hints.platformVersion,
    });
})();
