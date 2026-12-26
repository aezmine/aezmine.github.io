/* Visitors dashboard inside admin.html. Data comes from /api/visits (admin only). */
(function () {
    'use strict';
    const el = (tag, props = {}, ...kids) => {
        const n = document.createElement(tag);
        for (const [k, v] of Object.entries(props)) k.includes('-') || k === 'role' ? n.setAttribute(k, v) : (n[k] = v);
        n.append(...kids.filter(k => k != null));
        return n;
    };
    const DAY = 86400000, HOUR = 3600000;
    let days = 7;
    const names = new Intl.DisplayNames(['en'], { type: 'region' });
    const country = v => { try { return v.country ? names.of(v.country) : 'Unknown'; } catch { return v.country; } };
    const source = v => {
        if (v.campaign) return v.campaign;
        if (!v.referrer) return 'Direct / unknown';
        try { const h = new URL(v.referrer).hostname.replace(/^www\./, ''); return h === location.hostname ? 'This website' : h; } catch { return v.referrer; }
    };
    const page = v => ({ '/': 'Home', '/index.html': 'Home', '/ats.html': 'ATS page', '/ats': 'ATS page' }[v.page] || v.page);
    const time = v => new Date(v.at).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
    const duration = s => !s ? '—' : s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
    const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

    function tile(label, value) {
        return el('div', { className: 'tile' }, el('span', { className: 'tile-label', textContent: label }), el('strong', { textContent: value }));
    }

    function chart(visits) {
        const hourly = days === 1, step = hourly ? HOUR : DAY, count = hourly ? 24 : days;
        const start = new Date(); hourly ? start.setMinutes(0, 0, 0) : start.setHours(0, 0, 0, 0);
        const slots = Array.from({ length: count }, (_, i) => {
            const d = new Date(start);
            hourly ? d.setHours(d.getHours() - (count - 1 - i)) : d.setDate(d.getDate() - (count - 1 - i));
            return { from: d.getTime(), n: 0 };
        });
        visits.forEach(v => { const t = new Date(v.at).getTime(); for (let i = count - 1; i >= 0; i--) if (t >= slots[i].from) { slots[i].n++; break; } });
        const max = Math.max(4, ...slots.map(s => s.n)), top = Math.ceil(max / 2) * 2;
        const label = t => hourly ? new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : new Date(t).toLocaleDateString([], { day: 'numeric', month: 'short' });
        const tip = el('div', { className: 'tip', hidden: true });
        const plot = el('div', { className: 'plot' }, ...slots.map((s, i) => {
            const bar = el('span', { className: 'bar-fill' });
            bar.style.height = `${s.n / top * 100}%`;
            const col = el('div', { className: 'col', tabIndex: 0, role: 'img', 'aria-label': `${label(s.from)}: ${plural(s.n, 'page view')}` }, bar);
            const on = () => {
                tip.replaceChildren(el('strong', { textContent: plural(s.n, 'page view') }), el('span', { textContent: label(s.from) }));
                tip.hidden = false;
                tip.style.left = `${Math.min(88, Math.max(12, (i + 0.5) / count * 100))}%`;
            };
            col.onmouseenter = col.onfocus = on;
            col.onmouseleave = col.onblur = () => { tip.hidden = true; };
            return col;
        }), tip);
        const mid = Math.floor((count - 1) / 2);
        return el('section', { className: 'viz' }, el('h2', { textContent: hourly ? 'Page views per hour' : 'Page views per day' }),
            el('div', { className: 'chart' }, el('div', { className: 'y' }, ...[top, top / 2, 0].map(n => el('span', { textContent: n }))), plot),
            el('div', { className: 'x' }, ...[0, mid, count - 1].map(i => el('span', { textContent: label(slots[i].from) }))));
    }

    function ranking(title, visits, key) {
        const counts = new Map();
        visits.forEach(v => { for (const k of [].concat(key(v))) counts.set(k, (counts.get(k) || 0) + 1); });
        const sorted = [...counts].sort((a, b) => b[1] - a[1]), rows = sorted.slice(0, 5);
        const rest = sorted.slice(5).reduce((n, x) => n + x[1], 0);
        if (rest) rows.push(['Other', rest]);
        const max = Math.max(1, ...rows.map(x => x[1]));
        return el('section', { className: 'viz' }, el('h2', { textContent: title }), ...(rows.length ? rows.map(([name, n]) => {
            const fill = el('span'); fill.style.width = `${n / max * 100}%`;
            return el('div', { className: 'rank', title: `${name}: ${n}` }, el('span', { className: 'rank-name', textContent: name }), el('span', { className: 'rank-n', textContent: n }), el('div', { className: 'rank-bar' }, fill));
        }) : [el('p', { className: 'hint', textContent: 'Nothing yet.' })]));
    }

    const DETAILS = [['IP address', v => v.ip], ['Hostname', v => v.hostname || 'None published'], ['Network', v => v.network], ['Location', v => [v.city, v.region, country(v)].filter(Boolean).join(', ')],
        ['Device', v => [v.device, v.model].filter(Boolean).join(' · ')], ['System', v => v.os], ['Browser', v => v.browser], ['Screen', v => v.screen], ['Language', v => v.language], ['Time zone', v => v.timezone],
        ['Came from', v => v.referrer || source(v)], ['Time on page', v => duration(v.seconds)], ['Actions', v => v.actions.join(', ') || 'None'], ['User agent', v => v.userAgent]];

    function table(visits) {
        const body = el('tbody'), more = el('button', { type: 'button', className: 'btn btn-outline btn-sm', textContent: 'Show more' });
        const seen = el('p', { className: 'hint' });
        let shown = 50, found = visits;
        const views = new Map();
        visits.forEach(v => views.set(v.ip, (views.get(v.ip) || 0) + 1));
        const draw = () => {
            body.replaceChildren(...found.slice(0, shown).flatMap(v => {
                const detail = el('tr', { className: 'detail', hidden: true }, el('td', { colSpan: 6 }, el('dl', {}, ...DETAILS.map(([k, get]) => el('div', {}, el('dt', { textContent: k }), el('dd', { textContent: get(v) || '—' }))),
                    el('div', {}, el('dt', { textContent: 'Views from this IP' }), el('dd', { textContent: views.get(v.ip) })))));
                const open = el('button', { type: 'button', className: 'row-toggle', 'aria-expanded': 'false', textContent: time(v) });
                const cell = (main, sub) => el('td', {}, el('span', { textContent: main || '—' }), sub ? el('small', { textContent: sub }) : null);
                const row = el('tr', { className: 'visit' }, el('td', {}, open), cell(v.ip, v.hostname), cell(country(v), v.city), cell(v.model || v.device, v.os), cell(v.browser), cell(page(v), v.actions.join(', ')));
                row.onclick = () => { detail.hidden = !detail.hidden; open.setAttribute('aria-expanded', String(!detail.hidden)); };
                return [row, detail];
            }));
            more.hidden = found.length <= shown;
            seen.textContent = found.length ? `Showing ${Math.min(shown, found.length)} of ${plural(found.length, 'page view')}. Click a row for full details.` : 'No matching visits.';
        };
        more.onclick = () => { shown += 50; draw(); };
        const search = el('input', { type: 'search', placeholder: 'Search IP, country, device…', 'aria-label': 'Search visits' });
        search.oninput = () => {
            const q = search.value.trim().toLowerCase();
            found = q ? visits.filter(v => [country(v), source(v), ...Object.values(v).flat()].join(' ').toLowerCase().includes(q)) : visits;
            shown = 50; draw();
        };
        const csv = el('button', { type: 'button', className: 'btn btn-outline btn-sm', textContent: 'Export CSV' });
        csv.onclick = () => {
            const keys = ['at', 'ip', 'hostname', 'network', 'country', 'region', 'city', 'device', 'model', 'os', 'browser', 'screen', 'language', 'timezone', 'page', 'referrer', 'campaign', 'seconds', 'actions', 'userAgent'];
            // A leading quote stops spreadsheets running visitor text as a formula
            const safe = x => `"${String(x ?? '').replace(/^[=+\-@\t]/, "'$&").replace(/"/g, '""')}"`;
            const lines = [keys.join(','), ...found.map(v => keys.map(k => safe([].concat(v[k]).join('; '))).join(','))];
            const a = el('a', { href: URL.createObjectURL(new Blob(['\ufeff' + lines.join('\r\n')], { type: 'text/csv' })), download: 'visitors.csv' });
            a.click(); URL.revokeObjectURL(a.href);
        };
        draw();
        return el('section', { className: 'viz' }, el('div', { className: 'table-head' }, el('h2', { textContent: 'Visits' }), search, csv), seen,
            el('div', { className: 'table-wrap' }, el('table', {}, el('thead', {}, el('tr', {}, ...['Time', 'IP / hostname', 'Location', 'Device', 'Browser', 'Page'].map(t => el('th', { textContent: t, scope: 'col' })))), body)), more);
    }

    window.renderVisitors = function (box, getToken) {
        const out = el('div');
        const range = el('select', { 'aria-label': 'Period' }, ...[[1, 'Last 24 hours'], [7, 'Last 7 days'], [30, 'Last 30 days'], [90, 'Last 90 days']].map(([v, t]) => el('option', { value: v, textContent: t, selected: v === days })));
        const refresh = el('button', { type: 'button', className: 'btn btn-outline btn-sm', textContent: 'Refresh' });
        let latest = 0;
        const load = async () => {
            const mine = ++latest;
            out.replaceChildren(el('p', { className: 'hint', role: 'status', textContent: 'Loading visits…' }));
            try {
                const res = await fetch(`/api/visits?days=${days}`, { headers: { Authorization: `Bearer ${await getToken()}` } });
                const body = await res.json().catch(() => ({}));
                if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
                if (mine !== latest) return;
                const { visits, capped } = body;
                if (!visits.length) return out.replaceChildren(el('p', { className: 'hint', textContent: 'No visits in this period yet. Your own visits from this browser are not counted.' }));
                const timed = visits.filter(v => v.seconds).map(v => v.seconds).sort((a, b) => a - b);
                out.replaceChildren(...[
                    capped ? el('p', { className: 'notice', textContent: 'Showing the newest 2,000 page views only. Choose a shorter period for complete totals.' }) : null,
                    el('div', { className: 'tiles' }, tile('Page views', visits.length.toLocaleString()), tile('Visitors (by IP)', new Set(visits.map(v => v.ip)).size.toLocaleString()),
                        tile('PDF opens', visits.filter(v => v.actions.some(a => a.endsWith('PDF'))).length.toLocaleString()), tile('Typical time on page', duration(timed[Math.floor(timed.length / 2)]))),
                    chart(visits),
                    el('div', { className: 'rankings' }, ranking('Countries', visits, country), ranking('Came from', visits, source), ranking('Devices', visits, v => v.device), ranking('Browsers', visits, v => v.browser.replace(/ \d+$/, '')), ranking('Systems', visits, v => v.os), ranking('Actions', visits, v => v.actions)),
                    table(visits)].filter(Boolean));
            } catch (e) {
                if (mine === latest) out.replaceChildren(el('p', { className: 'error', role: 'alert', textContent: `Could not load visits: ${e.message}` }));
            }
        };
        range.onchange = () => { days = Number(range.value); load(); };
        refresh.onclick = load;
        box.replaceChildren(el('div', { className: 'visitors-head' }, el('h1', { textContent: 'Visitors' }), range, refresh), out);
        load();
    };
})();
