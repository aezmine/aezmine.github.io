/* Works out who looks interested, from what they did on the site. Used by the dashboard
   (admin-visitors.js) and by the phone alerts (api/visits.js), so both always agree.
   The points are a judgement, not a measurement: change them here. */
(function (root) {
    'use strict';
    const MIN = 60000, HOUR = 60 * MIN;
    const HIGH = 60, MEDIUM = 30;
    const LINK = /^[a-z]{4}\d{2}$/; // code of a personal link, as in minazmin.my/?ref=abcd12

    // Home and phone providers say nothing about the visitor; anything else with its own network usually does
    const HOSTING = /amazon|aws|google|microsoft|azure|digitalocean|ovh|hetzner|linode|akamai|cloudflare|fastly|oracle|m247|datacamp|vultr|choopa|contabo|leaseweb|alibaba|tencent|shinjiru|exabytes|hosting|hostinger|datacent|data cent|\bvpn\b|\bcloud\b|\bcolo/i;
    const PROVIDER = /tele(kom|com|communication|fonica|nor|2)|\btm (technology|net)|tmnet|maxis|binariang|celcom|digi\b|digiix|u mobile|unifi|\bytl\b|time dotcom|time-?net|allo |astro|singtel|singnet|starhub|\bm1 |mobile|wireless|broadband|cable|comcast|charter|cox |verizon|at&t|vodafone|orange|t-mobile|internet|communications|\bisp\b|fib(er|re)|\bjio\b|airtel|indosat|telkom|viettel|vnpt|netnam|globe|pldt|converge|starlink|space ?x|satellite/i;
    function networkKind(v) {
        if (!v.org) return 'unknown';
        return HOSTING.test(v.org) ? 'hosting' : PROVIDER.test(v.org) ? 'provider' : 'organisation';
    }

    const JOBS = /(^|\.)(linkedin|jobstreet|indeed|glassdoor|hiredly|ricebowl|maukerja|foundit|jobsdb|wellfound)\./i;
    const host = v => { try { return new URL(v.referrer).hostname; } catch { return ''; } };
    const has = (visits, ...names) => visits.some(v => v.actions.some(a => names.includes(a)));

    // One person's page views, oldest first
    function score(visits) {
        const reasons = [], add = (points, text) => reasons.push({ points, text });
        const seconds = visits.reduce((n, v) => n + v.seconds, 0);
        const read = name => visits.reduce((n, v) => n + (v.sections?.[name] || 0), 0);
        const starts = visits.map(v => new Date(v.at).getTime());
        const gap = Math.max(0, ...starts.slice(1).map((t, i) => t - starts[i]));

        if (has(visits, 'Clicked email', 'Clicked phone', 'Copied contact details')) add(35, 'Went for your contact details');
        if (has(visits, 'Downloaded PDF', 'Opened PDF')) add(25, 'Opened or downloaded your PDF');
        if (has(visits, 'Printed page')) add(20, 'Printed your resume');
        if (has(visits, 'Clicked LinkedIn')) add(15, 'Looked at your LinkedIn');
        if (has(visits, 'Clicked GitHub')) add(10, 'Looked at your GitHub');
        if (has(visits, 'Asked the chatbot')) add(10, 'Asked the chatbot a question');
        if (seconds >= 180) add(20, 'Read for over 3 minutes');
        else if (seconds >= 60) add(12, 'Read for over a minute');
        else if (seconds >= 30) add(5, 'Read for over 30 seconds');
        if (read('experience') >= 10) add(8, 'Read your work experience');
        if (read('projects') >= 10) add(8, 'Read your projects');
        if (gap >= 12 * HOUR) add(20, 'Came back another day');
        else if (gap >= 30 * MIN) add(8, 'Came back later the same day');
        if (visits.some(v => LINK.test(v.campaign))) add(10, 'Used a link you sent');
        if (visits.some(v => v.campaign === 'pdf')) add(10, 'Came from the link in your PDF');
        if (visits.some(v => JOBS.test(host(v)))) add(8, 'Came from LinkedIn or a job site');
        if (visits.some(v => networkKind(v) === 'organisation')) add(10, 'On a company or university network');
        if (visits.every(v => networkKind(v) === 'hosting')) add(-30, 'On a cloud or VPN network, may be automated');

        reasons.sort((a, b) => Math.abs(b.points) - Math.abs(a.points));
        const total = Math.min(100, Math.max(0, reasons.reduce((n, r) => n + r.points, 0)));
        return { score: total, level: total >= HIGH ? 'High' : total >= MEDIUM ? 'Medium' : 'Low', reasons, seconds };
    }

    // Nothing is stored on visitors' devices, so "same person" means same IP and same kind of device
    const personKey = v => [v.ip, v.os, v.model, String(v.browser).replace(/ [\d.]+$/, '')].join('|');

    const api = { score, networkKind, personKey, LINK };
    if (typeof module !== 'undefined') module.exports = api; else root.Interest = api;
})(this);
