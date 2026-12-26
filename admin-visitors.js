/* Visitors dashboard inside admin.html. Data comes from /api/visits (admin only), scores from interest.js. */
(function () {
    'use strict';
    const DAY = 86400000, LIVE = 45000, POLL = 15000;
    const el = (tag, props = {}, ...kids) => {
        const n = document.createElement(tag);
        for (const [k, v] of Object.entries(props)) k.includes('-') || k === 'role' ? n.setAttribute(k, v) : (n[k] = v);
        n.append(...kids.flat(Infinity).filter(k => k != null));
        return n;
    };
    const button = (text, onclick, className = 'btn btn-outline btn-sm', props = {}) => el('button', { type: 'button', textContent: text, onclick, className, ...props });
    const store = (key, value) => { try { if (value === undefined) return JSON.parse(localStorage.getItem(key)); localStorage.setItem(key, JSON.stringify(value)); } catch { return null; } };

    /* ── State: kept while you switch between admin sections ── */
    const S = { days: 7, tab: 'interest', filters: {}, search: '', shown: 50, open: new Set(), visits: new Map(), links: [], offset: 0, since: 0, capped: false, showHidden: false, known: null };
    const hidden = new Set(store('hiddenVisitors') || []);
    let alerts = store('visitorAlerts') === true && window.Notification?.permission === 'granted';
    let out, getToken, latest = 0, timer, drawn = '';

    /* ── Wording ────────────────────────────────────────────── */
    const names = new Intl.DisplayNames(['en'], { type: 'region' });
    const country = v => { try { return v.country ? names.of(v.country) : 'Unknown'; } catch { return v.country; } };
    const linkOf = v => S.links.find(l => l.id === v.campaign);
    const source = v => {
        if (v.campaign === 'pdf') return 'Your PDF';
        if (v.campaign) return linkOf(v) ? `Link: ${linkOf(v).label}` : v.campaign;
        if (!v.referrer) return 'Direct / unknown';
        try { const h = new URL(v.referrer).hostname.replace(/^www\./, ''); return h === location.hostname ? 'This website' : h; } catch { return v.referrer; }
    };
    const page = v => ({ '/': 'Home', '/index.html': 'Home', '/ats.html': 'ATS page', '/ats': 'ATS page' }[v.page] || v.page);
    const at = v => new Date(v.at).getTime();
    const time = t => new Date(t).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
    const duration = s => !s ? '—' : s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
    const plural = (n, word, many = `${word}s`) => `${n.toLocaleString()} ${n === 1 ? word : many}`;
    const now = () => Date.now() + S.offset;
    const relative = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });
    const ago = t => {
        const s = (t - now()) / 1000;
        return s > -60 ? 'just now' : s > -3600 ? relative.format(Math.round(s / 60), 'minute') : s > -86400 ? relative.format(Math.round(s / 3600), 'hour') : relative.format(Math.round(s / 86400), 'day');
    };
    const isLive = v => !!v.seen && now() - new Date(v.seen).getTime() < LIVE;
    const openedPdf = v => v.actions.some(a => a.endsWith('PDF'));
    const SECTIONS = { summary: 'Summary', skills: 'Skills', experience: 'Experience', projects: 'Projects', education: 'Education', additional: 'Additional' };
    const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
    const hours = i => `${String(i * 3).padStart(2, '0')}:00–${String(i * 3 + 3).padStart(2, '0')}:00`;
    const slotOf = v => { const d = new Date(v.at); return `${(d.getDay() + 6) % 7}-${Math.floor(d.getHours() / 3)}`; };
    const slotName = s => { const [d, h] = s.split('-').map(Number); return `${WEEKDAYS[d]} ${hours(h)}`; };

    /* ── Filters: click any bar, row or square ─────────────── */
    const bucket = t => { const d = new Date(t); S.days === 1 ? d.setMinutes(0, 0, 0) : d.setHours(0, 0, 0, 0); return d.getTime(); };
    const bucketName = t => S.days === 1 ? new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : new Date(t).toLocaleDateString([], { day: 'numeric', month: 'short' });
    const FILTERS = {
        country: ['Country', country], source: ['Came from', source], device: ['Device', v => v.device], browser: ['Browser', v => v.browser.replace(/ [\d.]+$/, '')],
        org: ['Network', v => v.org || 'Unknown'], action: ['Action', v => v.actions], when: ['Time', v => bucket(at(v)), bucketName], slot: ['Time of week', slotOf, slotName],
        pdf: ['PDF', openedPdf, () => 'opened'],
    };
    const matches = (v, except) => Object.entries(S.filters).every(([k, x]) => k === except || [].concat(FILTERS[k][1](v)).includes(x));
    function toggle(key, value) {
        if (S.filters[key] === value) delete S.filters[key]; else S.filters[key] = value;
        S.shown = 50; draw();
    }

    /* ── Data for one drawing ──────────────────────────────── */
    const all = () => [...S.visits.values()];
    const inPeriod = v => at(v) >= now() - S.days * DAY;
    const current = except => all().filter(v => inPeriod(v) && matches(v, except)).sort((a, b) => at(b) - at(a));
    const previous = () => all().filter(v => !inPeriod(v) && at(v) >= now() - 2 * S.days * DAY && matches(v, 'when'));
    const tally = (visits, key) => { const m = new Map(); visits.forEach(v => { for (const k of [].concat(key(v))) m.set(k, (m.get(k) || 0) + 1); }); return [...m].sort((a, b) => b[1] - a[1]); };
    function people() {
        const groups = new Map();
        for (const v of all()) { const k = Interest.personKey(v); groups.has(k) ? groups.get(k).push(v) : groups.set(k, [v]); }
        return [...groups].filter(([, visits]) => visits.some(v => inPeriod(v) && matches(v))).map(([key, visits]) => {
            visits.sort((a, b) => at(a) - at(b));
            const last = visits.at(-1), link = visits.map(linkOf).find(Boolean), withOrg = visits.find(v => Interest.networkKind(v) === 'organisation');
            const spot = [...new Set([last.city, country(last)])].filter(x => x && x !== 'Unknown').join(', ');
            return {
                key, visits, last, live: visits.some(isLive), ...Interest.score(visits),
                title: link ? `Your link: ${link.label}` : withOrg ? withOrg.org : `Visitor from ${spot || 'an unknown place'}`,
                sub: [link || withOrg ? spot : '', [last.device, last.model].filter(Boolean).join(' '), last.browser].filter(Boolean).join(' · '),
            };
        }).sort((a, b) => b.live - a.live || b.score - a.score || at(b.last) - at(a.last));
    }

    /* ── Tiles ──────────────────────────────────────────────── */
    function tile(label, value, before, onclick, props = {}) {
        const diff = before == null || S.days > 45 ? null : value - before;
        const note = diff == null ? null : el('span', { className: 'tile-note', textContent: diff ? `${diff > 0 ? '▲' : '▼'} ${Math.abs(diff).toLocaleString()} vs ${S.days === 1 ? 'the day before' : `previous ${S.days} days`}` : 'Same as before' });
        return el('button', { type: 'button', className: 'tile', onclick, 'data-k': `tile-${label}`, ...props }, el('span', { className: 'tile-label', textContent: label }), el('strong', { textContent: value.toLocaleString() }), note);
    }
    function tiles(list) {
        const visits = current(), before = previous(), ips = x => new Set(x.map(v => v.ip)).size, live = list.filter(p => p.live).length;
        const go = tab => () => { S.tab = tab; draw(); };
        return el('div', { className: 'tiles' }, tile('On your site now', live, null, go('interest'), { className: `tile${live ? ' is-live' : ''}` }),
            tile('High interest', list.filter(p => p.level === 'High' && !hidden.has(p.key)).length, null, go('interest')),
            tile('Visitors (by IP)', ips(visits), ips(before), go('visits')), tile('Page views', visits.length, before.length, go('traffic')),
            tile('PDF opens', visits.filter(openedPdf).length, before.filter(openedPdf).length, () => toggle('pdf', true), { 'aria-pressed': String(!!S.filters.pdf) }));
    }

    /* ── Tab: who is interested ────────────────────────────── */
    function attention(visits) {
        const known = visits.filter(v => Object.keys(v.sections).length);
        const rows = Object.entries(SECTIONS).map(([k, name]) => {
            const s = known.map(v => v.sections[k] || 0).filter(n => n >= 3);
            return { name, share: known.length ? Math.round(s.length / known.length * 100) : 0, average: s.length ? Math.round(s.reduce((a, b) => a + b) / s.length) : 0 };
        });
        return { total: known.length, rows: rows.sort((a, b) => b.share - a.share || b.average - a.average) };
    }
    function insights(list) {
        const lines = [], add = (text, label, action) => lines.push(el('li', {}, el('span', { textContent: text }), button(label, action, 'link', { 'data-k': `tip-${lines.length}` })));
        const top = list.find(p => p.level === 'High' && !hidden.has(p.key)), go = tab => () => { S.tab = tab; draw(); };
        if (top) add(`${top.title} looks most interested (${top.score}/100), last here ${ago(at(top.last))}. A good time to follow up.`, 'See why', () => profile(top));
        const unopened = S.links.find(l => now() - new Date(l.made) > 3 * DAY && !all().some(v => v.campaign === l.id));
        if (unopened) add(`Your link for ${unopened.label} has not been opened in the visits loaded here. You made it ${ago(new Date(unopened.made).getTime())}.`, 'Links', go('links'));
        const visits = current(), read = attention(visits), best = read.rows[0], worst = read.rows.at(-1);
        if (read.total >= 5 && best.share > worst.share) add(`${best.name} is your most-read section (${best.share}% of readers). ${worst.name} is read least (${worst.share}%).`, 'Details', go('traffic'));
        const [busiest] = tally(visits, slotOf);
        if (visits.length >= 20 && busiest[1] >= 4) add(`Busiest time: ${slotName(busiest[0])}, with ${plural(busiest[1], 'page view')}.`, 'Show these', () => toggle('slot', busiest[0]));
        return lines.length ? el('section', { className: 'insights' }, el('h2', { textContent: 'What stands out' }), el('ul', {}, lines)) : null;
    }
    function ring(p) {
        const n = el('span', { className: `ring ${p.level.toLowerCase()}`, role: 'img', 'aria-label': `Interest ${p.score} out of 100` }, el('b', { textContent: p.score }));
        n.style.setProperty('--p', p.score);
        return n;
    }
    const liveMark = () => el('span', { className: 'live', textContent: 'Here now' });
    const marks = p => el('span', { className: 'marks' }, el('span', { className: `badge ${p.level.toLowerCase()}`, textContent: `${p.level} interest` }), p.live ? liveMark() : null);
    function interest(list) {
        const visible = list.filter(p => S.showHidden || !hidden.has(p.key)), top = visible.slice(0, 24), away = list.filter(p => hidden.has(p.key)).length;
        return [insights(list), el('section', { className: 'viz' },
            el('div', { className: 'table-head' }, el('h2', { textContent: 'People here now, then most interested' }), away ? button(S.showHidden ? 'Hide them again' : `Show ${plural(away, 'hidden person', 'hidden people')}`, () => { S.showHidden = !S.showHidden; draw(); }, 'link', { 'data-k': 'hidden' }) : null),
            el('p', { className: 'hint', textContent: 'The score is an estimate from what they did here. A “person” is one IP address on one kind of device, so people sharing an office or phone network can be mixed together.' }),
            el('div', { className: 'people' }, top.map(p => el('button', { type: 'button', className: 'person', onclick: () => profile(p), 'data-k': `p-${p.key}` }, ring(p),
                el('span', { className: 'person-main' }, el('strong', { textContent: p.title }), el('span', { className: 'person-sub', textContent: p.sub }),
                    el('span', { className: 'person-sub', textContent: `${plural(p.visits.length, 'page view')} · ${ago(at(p.last))}` }), marks(p)),
                el('span', { className: 'why' }, p.reasons.slice(0, 3).map(r => el('span', { textContent: r.text })))))),
            top.length ? null : el('p', { className: 'hint', textContent: 'Nobody matches.' }),
            visible.length > top.length ? el('p', { className: 'hint', textContent: `Showing the top ${top.length} of ${visible.length}.` }) : null)];
    }

    const DETAILS = [['IP address', v => v.ip], ['Hostname', v => v.hostname || 'None published'], ['Network', v => [v.org, v.network].filter(Boolean).join(' · ')], ['Location', v => [v.city, v.region, country(v)].filter(Boolean).join(', ')],
        ['Device', v => [v.device, v.model].filter(Boolean).join(' · ')], ['System', v => v.os], ['Browser', v => v.browser], ['Screen', v => v.screen], ['Language', v => v.language], ['Time zone', v => v.timezone],
        ['Came from', v => v.referrer || source(v)], ['Active time', v => duration(v.seconds)], ['Scrolled', v => (v.scroll ? `${v.scroll}% of the page` : '')], ['Actions', v => v.actions.join(', ') || 'None'], ['User agent', v => v.userAgent]];
    const details = v => el('dl', {}, DETAILS.map(([k, get]) => el('div', {}, el('dt', { textContent: k }), el('dd', { textContent: get(v) || '—' }))));

    function profile(p) {
        const read = Object.keys(SECTIONS).map(k => [SECTIONS[k], p.visits.reduce((n, v) => n + (v.sections[k] || 0), 0)]).filter(x => x[1]), max = Math.max(1, ...read.map(x => x[1]));
        const close = () => box.close();
        const hide = () => { hidden.has(p.key) ? hidden.delete(p.key) : hidden.add(p.key); store('hiddenVisitors', [...hidden]); close(); };
        const box = el('dialog', { className: 'profile', 'aria-label': p.title },
            el('div', { className: 'profile-head' }, ring(p), el('div', {}, el('h2', { textContent: p.title }), el('p', { className: 'person-sub', textContent: p.sub }), marks(p)), button('×', close, 'icon', { 'aria-label': 'Close' })),
            el('h3', { textContent: `Why ${p.score} out of 100` }),
            p.reasons.length ? el('ul', { className: 'points' }, p.reasons.map(r => el('li', {}, el('span', { textContent: r.text }), el('b', { textContent: `${r.points > 0 ? '+' : '−'}${Math.abs(r.points)}` })))) : el('p', { className: 'hint', textContent: 'Only a quick look so far.' }),
            read.length ? el('h3', { textContent: 'What they read' }) : null, read.map(([name, s]) => bar(name, duration(s), s / max)),
            el('h3', { textContent: 'What they did, newest first' }),
            el('ol', { className: 'journey' }, [...p.visits].reverse().slice(0, 30).map(v => el('li', {}, el('strong', { textContent: `${page(v)} · ${time(v.at)}` }),
                el('span', { textContent: [`From ${source(v)}`, v.seconds ? `${duration(v.seconds)} active` : '', v.scroll ? `scrolled ${v.scroll}%` : ''].filter(Boolean).join(' · ') }),
                v.actions.length ? el('span', { className: 'did', textContent: v.actions.join(' → ') }) : null))),
            el('h3', { textContent: 'Latest visit in detail' }), el('div', { className: 'detail' }, details(p.last)),
            el('div', { className: 'profile-foot' }, button(hidden.has(p.key) ? 'Show in list again' : 'Hide from list', hide), button('Close', close, 'btn btn-primary btn-sm')));
        box.onclick = e => { if (e.target === box) close(); };
        box.onclose = () => { box.remove(); draw(); };
        document.body.append(box);
        box.showModal();
    }

    /* ── Tab: traffic ───────────────────────────────────────── */
    function bar(name, value, share) {
        const fill = el('span'); fill.style.width = `${share * 100}%`;
        return el('div', { className: 'rank' }, el('span', { className: 'rank-name', textContent: name }), el('span', { className: 'rank-n', textContent: value }), el('span', { className: 'rank-bar' }, fill));
    }
    function chart() {
        const count = S.days === 1 ? 24 : S.days, base = new Date(bucket(now())), chosen = S.filters.when;
        const slots = Array.from({ length: count }, (_, i) => { const d = new Date(base), back = count - 1 - i; S.days === 1 ? d.setHours(d.getHours() - back) : d.setDate(d.getDate() - back); return { from: d.getTime(), n: 0 }; });
        const byTime = new Map(slots.map(s => [s.from, s]));
        current('when').forEach(v => { const s = byTime.get(bucket(at(v))); if (s) s.n++; });
        const top = Math.ceil(Math.max(4, ...slots.map(s => s.n)) / 2) * 2, tip = el('div', { className: 'tip', hidden: true });
        const plot = el('div', { className: 'plot' }, slots.map((s, i) => {
            const fill = el('span', { className: 'bar-fill' }); fill.style.height = `${s.n / top * 100}%`;
            const col = el('button', { type: 'button', className: `col${chosen && chosen !== s.from ? ' faded' : ''}`, 'aria-label': `${bucketName(s.from)}: ${plural(s.n, 'page view')}`, 'aria-pressed': String(chosen === s.from), 'data-k': `bar-${s.from}`, onclick: () => toggle('when', s.from) }, fill);
            col.onmouseenter = col.onfocus = () => {
                tip.replaceChildren(el('strong', { textContent: plural(s.n, 'page view') }), el('span', { textContent: bucketName(s.from) }));
                tip.hidden = false;
                tip.style.left = `${Math.min(88, Math.max(12, (i + 0.5) / count * 100))}%`;
            };
            col.onmouseleave = col.onblur = () => { tip.hidden = true; };
            return col;
        }), tip);
        return el('section', { className: 'viz' }, el('h2', { textContent: S.days === 1 ? 'Page views per hour' : 'Page views per day' }),
            el('div', { className: 'chart' }, el('div', { className: 'y' }, [top, top / 2, 0].map(n => el('span', { textContent: n }))), plot),
            el('div', { className: 'x' }, [0, Math.floor((count - 1) / 2), count - 1].map(i => el('span', { textContent: bucketName(slots[i].from) }))));
    }
    function heatmap() {
        const counts = new Map(tally(current('slot'), slotOf)), max = Math.max(4, ...counts.values()), chosen = S.filters.slot, parts = [...Array(8).keys()];
        return el('section', { className: 'viz' }, el('h2', { textContent: 'When people visit (your time)' }), el('div', { className: 'heat', role: 'group', 'aria-label': 'Page views by weekday and time' },
            el('span'), parts.map(h => el('span', { className: 'heat-label', textContent: `${String(h * 3).padStart(2, '0')}h` })),
            WEEKDAYS.map((d, i) => [el('span', { className: 'heat-label day', textContent: d }), parts.map(h => {
                const slot = `${i}-${h}`, n = counts.get(slot) || 0, text = `${slotName(slot)}: ${plural(n, 'page view')}`;
                return el('button', { type: 'button', className: `cell l${n ? Math.ceil(n / max * 4) : 0}${chosen && chosen !== slot ? ' faded' : ''}`, textContent: n || '', disabled: !n, title: text, 'aria-label': text, 'aria-pressed': String(chosen === slot), 'data-k': `slot-${slot}`, onclick: () => toggle('slot', slot) });
            })])));
    }
    function sectionsRead() {
        const { total, rows } = attention(current());
        return el('section', { className: 'viz' }, el('h2', { textContent: 'What people read' }), total ? rows.map(r => bar(r.name, r.share ? `${r.share}% of readers · ${duration(r.average)} on average` : '0%', r.share / 100)) : el('p', { className: 'hint', textContent: 'No reading data yet. It comes from new visits to your main page.' }));
    }
    function ranking(title, key) {
        const sorted = tally(current(key), FILTERS[key][1]), rows = sorted.slice(0, 6), max = Math.max(1, ...rows.map(x => x[1])), chosen = S.filters[key];
        const rest = sorted.slice(6).reduce((n, x) => n + x[1], 0);
        return el('section', { className: 'viz' }, el('h2', { textContent: title }), rows.length ? rows.map(([name, n]) => {
            const fill = el('span'); fill.style.width = `${n / max * 100}%`;
            return el('button', { type: 'button', className: `rank${chosen !== undefined && chosen !== name ? ' faded' : ''}`, title: `${name}: ${n}`, 'aria-pressed': String(chosen === name), 'data-k': `${key}-${name}`, onclick: () => toggle(key, name) },
                el('span', { className: 'rank-name', textContent: name }), el('span', { className: 'rank-n', textContent: n }), el('span', { className: 'rank-bar' }, fill));
        }) : el('p', { className: 'hint', textContent: 'Nothing yet.' }), rest ? el('p', { className: 'hint', textContent: `And ${rest.toLocaleString()} more from others` }) : null);
    }
    const traffic = () => [el('p', { className: 'hint', textContent: 'Click any bar, square or name to see only those visits.' }), chart(), el('div', { className: 'pair' }, sectionsRead(), heatmap()),
        el('div', { className: 'rankings' }, ranking('Came from', 'source'), ranking('Countries', 'country'), ranking('Networks', 'org'), ranking('Actions', 'action'), ranking('Devices', 'device'), ranking('Browsers', 'browser'))];

    /* ── Tab: personal links ───────────────────────────────── */
    const address = l => `${location.origin}/?ref=${l.id}`;
    function links() {
        const input = el('input', { type: 'text', maxLength: 80, placeholder: 'Company or person, e.g. Example Bank HR', 'aria-label': 'Who is this link for?', required: true, id: 'link-name' });
        const error = el('p', { className: 'error', role: 'alert' }), make = el('button', { className: 'btn btn-primary btn-sm', textContent: 'Create link' });
        const form = el('form', { className: 'link-form' }, input, make);
        form.onsubmit = async e => {
            e.preventDefault(); error.textContent = ''; make.disabled = true;
            try { S.links.push((await api('', 'PUT', { label: input.value })).link); draw(); document.getElementById('link-name')?.focus(); }
            catch (err) { error.textContent = `Not created: ${err.message}`; make.disabled = false; }
        };
        const rows = [...S.links].sort((a, b) => new Date(b.made) - new Date(a.made)).map(l => {
            const opens = all().filter(v => v.campaign === l.id), who = new Set(opens.map(Interest.personKey)).size;
            const copy = button('Copy', async () => { try { await navigator.clipboard.writeText(address(l)); copy.textContent = 'Copied'; } catch { copy.textContent = 'Select and copy it'; } }, undefined, { 'aria-label': `Copy the link for ${l.label}` });
            const remove = button('Delete', async () => {
                if (remove.textContent === 'Delete') { remove.textContent = 'Really delete?'; return; }
                remove.disabled = true;
                try { await api(`?link=${l.id}`, 'DELETE'); S.links = S.links.filter(x => x !== l); draw(); }
                catch (err) { error.textContent = `Not deleted: ${err.message}`; remove.disabled = false; }
            }, 'link');
            return el('li', {}, el('div', { className: 'link-main' }, el('strong', { textContent: l.label }), el('code', { textContent: address(l) }),
                el('span', { className: opens.length ? 'opened' : 'person-sub', textContent: opens.length ? `Opened ${plural(opens.length, 'time')} by ${plural(who, 'person', 'people')}, last ${ago(Math.max(...opens.map(at)))}` : `No visits in this period · made ${ago(new Date(l.made).getTime())}` })),
            opens.length ? button('Show visits', () => { S.filters = { source: `Link: ${l.label}` }; S.tab = 'interest'; draw(); }, 'link') : null, copy, remove);
        });
        return [el('section', { className: 'viz' }, el('h2', { textContent: 'Personal links' }), el('p', { className: 'hint', textContent: 'Make a different link for each company you apply to. When it is opened, you know which company it was.' }), form, error,
            rows.length ? el('ul', { className: 'links' }, rows) : el('p', { className: 'hint', textContent: 'No links yet.' }))];
    }

    /* ── Tab: all visits ───────────────────────────────────── */
    function visitsTab() {
        const visits = current(), body = el('tbody'), more = button('Show more', () => { S.shown += 50; fill(); }), seen = el('p', { className: 'hint' });
        let found = visits;
        const fill = () => {
            const q = S.search.trim().toLowerCase();
            found = q ? visits.filter(v => [country(v), source(v), v.actions, ...Object.values(v).filter(x => typeof x !== 'object')].join(' ').toLowerCase().includes(q)) : visits;
            body.replaceChildren(...found.slice(0, S.shown).flatMap(v => {
                const isOpen = S.open.has(v.id), detail = el('tr', { className: 'detail', hidden: !isOpen }, el('td', { colSpan: 6 }, details(v)));
                const expand = el('button', { type: 'button', className: 'row-toggle', 'aria-expanded': String(isOpen), textContent: time(v.at), 'data-k': `v-${v.id}` });
                const cell = (main, sub) => el('td', {}, el('span', { textContent: main || '—' }), sub ? el('small', { textContent: sub }) : null);
                const line = el('tr', { className: 'visit' }, el('td', {}, expand, isLive(v) ? liveMark() : null), cell(v.ip, v.org || v.hostname), cell(country(v), v.city), cell(v.model || v.device, v.os), cell(v.browser), cell(page(v), v.actions.join(', ')));
                line.onclick = () => { detail.hidden = !detail.hidden; detail.hidden ? S.open.delete(v.id) : S.open.add(v.id); expand.setAttribute('aria-expanded', String(!detail.hidden)); };
                return [line, detail];
            }));
            more.hidden = found.length <= S.shown;
            seen.textContent = found.length ? `Showing ${Math.min(S.shown, found.length)} of ${plural(found.length, 'page view')}. Click a row for full details.` : 'No matching visits.';
        };
        const search = el('input', { type: 'search', placeholder: 'Search IP, company, country…', 'aria-label': 'Search visits', value: S.search, oninput: () => { S.search = search.value; S.shown = 50; fill(); } });
        const csv = button('Export CSV', () => {
            const keys = ['at', 'ip', 'hostname', 'network', 'org', 'country', 'region', 'city', 'device', 'model', 'os', 'browser', 'screen', 'language', 'timezone', 'page', 'referrer', 'campaign', 'seconds', 'scroll', 'actions', 'userAgent'];
            // A leading quote stops spreadsheets running visitor text as a formula
            const safe = x => `"${String(x ?? '').replace(/^[=+\-@\t]/, "'$&").replace(/"/g, '""')}"`;
            const lines = [keys.join(','), ...found.map(v => keys.map(k => safe([].concat(v[k]).join('; '))).join(','))];
            const a = el('a', { href: URL.createObjectURL(new Blob(['\ufeff' + lines.join('\r\n')], { type: 'text/csv' })), download: 'visitors.csv' });
            a.click(); URL.revokeObjectURL(a.href);
        });
        fill();
        return [el('section', { className: 'viz' }, el('div', { className: 'table-head' }, el('h2', { textContent: 'All visits' }), search, csv), seen,
            el('div', { className: 'table-wrap' }, el('table', {}, el('thead', {}, el('tr', {}, ['Time', 'IP / network', 'Location', 'Device', 'Browser', 'Page'].map(t => el('th', { textContent: t, scope: 'col' })))), body)), more)];
    }

    /* ── Drawing ────────────────────────────────────────────── */
    const TABS = { interest: ['Interest', interest], traffic: ['Traffic', traffic], links: ['Personal links', links], visits: ['All visits', visitsTab] };
    const signature = () => JSON.stringify(all().map(v => [v.id, v.seconds, v.actions.length, isLive(v)]));
    function draw() {
        if (!out?.isConnected) return;
        drawn = signature();
        const focus = document.activeElement?.getAttribute?.('data-k'), list = people(), chips = Object.entries(S.filters), empty = !S.visits.size && S.tab !== 'links';
        out.replaceChildren(...[
            S.capped ? el('p', { className: 'notice', textContent: 'Only the newest 2,000 page views are loaded. Choose a shorter period for complete totals.' }) : null,
            tiles(list),
            chips.length ? el('div', { className: 'filters' }, el('span', { textContent: 'Showing only' }), chips.map(([k, x]) => button(`${FILTERS[k][0]}: ${(FILTERS[k][2] || String)(x)} ×`, () => toggle(k, x), 'chip-button', { title: 'Remove this filter' })), button('Clear all', () => { S.filters = {}; draw(); }, 'link')) : null,
            el('div', { className: 'tabs', role: 'group', 'aria-label': 'Views' }, Object.entries(TABS).map(([k, [name]]) => button(name, () => { S.tab = k; draw(); }, 'tab', { 'aria-pressed': String(S.tab === k), 'data-k': `tab-${k}` }))),
            ...(empty ? [el('p', { className: 'hint', textContent: 'No visits in this period yet. Your own visits from this browser are not counted.' })] : TABS[S.tab][1](list)),
        ].filter(Boolean));
        if (focus) [...out.querySelectorAll('[data-k]')].find(n => n.getAttribute('data-k') === focus)?.focus({ preventScroll: true });
    }

    /* ── Loading, live updates and alerts ──────────────────── */
    async function api(path, method = 'GET', body) {
        const res = await fetch(`/api/visits${path}`, { method, headers: { Authorization: `Bearer ${await getToken()}`, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
        return data;
    }
    function take({ visits, now: server }) {
        // Visits from before these fields existed get empty ones
        visits.forEach(v => S.visits.set(v.id, { sections: {}, actions: [], seconds: 0, scroll: 0, org: '', ...v }));
        S.offset = new Date(server) - Date.now();
        S.since = new Date(new Date(server) - 5000).toISOString();
    }
    function checkAlerts() {
        const high = people().filter(p => p.level === 'High' && !hidden.has(p.key));
        if (S.known && alerts) for (const p of high.filter(x => !S.known.has(x.key))) {
            const n = new Notification('Someone looks interested', { body: `${p.title} · ${p.score}/100\n${p.reasons.slice(0, 2).map(r => r.text).join(', ')}`, tag: p.key });
            n.onclick = () => { window.focus(); n.close(); };
        }
        S.known = new Set([...(S.known || []), ...high.map(p => p.key)]);
    }
    async function load() {
        const mine = ++latest;
        out.replaceChildren(el('p', { className: 'hint', role: 'status', textContent: 'Loading visits…' }));
        try {
            const data = await api(`?days=${Math.min(90, S.days * 2)}`); // twice the period, to compare with the one before
            if (mine !== latest) return;
            S.visits.clear(); S.links = data.links; S.capped = data.capped; S.known = null;
            take(data); checkAlerts(); draw();
        } catch (e) {
            if (mine === latest) { S.since = 0; out.replaceChildren(el('p', { className: 'error', role: 'alert', textContent: `Could not load visits: ${e.message}` })); }
        }
    }
    async function poll(status) {
        if (!out.isConnected) return clearInterval(timer);
        if (!S.since || (document.hidden && !alerts)) return;
        const mine = latest;
        try {
            const data = await api(`?since=${encodeURIComponent(S.since)}`);
            if (mine !== latest || !out.isConnected) return;
            take(data); checkAlerts();
            status.textContent = 'Live'; status.className = 'live';
            const typing = document.activeElement?.tagName === 'INPUT' && out.contains(document.activeElement);
            if (!typing && !document.querySelector('dialog[open]') && signature() !== drawn) draw();
        } catch { status.textContent = 'Not updating'; status.className = 'live off'; }
    }

    window.renderVisitors = function (box, token) {
        getToken = token;
        out = el('div');
        const range = el('select', { 'aria-label': 'Period' }, [[1, 'Last 24 hours'], [7, 'Last 7 days'], [30, 'Last 30 days'], [90, 'Last 90 days']].map(([v, t]) => el('option', { value: v, textContent: t, selected: v === S.days })));
        range.onchange = () => { S.days = Number(range.value); delete S.filters.when; load(); };
        const status = el('span', { className: 'live', textContent: 'Live', title: 'Updates every 15 seconds' });
        const bell = button('', async () => {
            if (!alerts && Notification.permission !== 'granted' && await Notification.requestPermission() !== 'granted') { bell.textContent = 'Alerts blocked by browser'; return; }
            alerts = !alerts; store('visitorAlerts', alerts); label();
        }, undefined, { title: 'Shows a desktop notification when someone reaches High interest, while this section is open' });
        const label = () => { bell.textContent = alerts ? 'Alerts on' : 'Turn on alerts'; bell.setAttribute('aria-pressed', String(alerts)); };
        label();
        box.replaceChildren(el('div', { className: 'visitors-head' }, el('h1', {}, 'Visitors ', status), window.Notification ? bell : '', range, button('Refresh', load)), out);
        clearInterval(timer);
        timer = setInterval(() => poll(status), POLL);
        load();
    };
})();
