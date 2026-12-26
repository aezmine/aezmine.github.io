// Generates every version of the resume from resume.json:
//   index.html, ats.html (the parts between "resume:xxx" markers),
//   chat-answers.js, resume.html, assets/AZMIN_RESUME.pdf, assets/resume-preview.png
// Usage: npm run resume          (needs Google Chrome; set CHROME_PATH if not found)
//        npm run resume -- --no-pdf
import { readFileSync, writeFileSync, existsSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const file = p => path.join(root, p);
const read = p => readFileSync(file(p), 'utf8');
const PDF = 'assets/AZMIN_RESUME.pdf';
const PREVIEW = 'assets/resume-preview.png';

/* ── Load and check the data ─────────────────────────────── */
let r;
try { r = JSON.parse(read('resume.json')); }
catch (e) { fail(`resume.json is not valid JSON (usually a missing or extra comma): ${e.message}`); }

for (const k of ['name', 'title', 'photo', 'contact', 'intro', 'summary', 'skills', 'experience', 'projects', 'education', 'languages', 'strengths', 'availability', 'targetRoles'])
    if (!r[k] || r[k].length === 0) fail(`resume.json: "${k}" is missing or empty`);
for (const k of ['email', 'phone', 'linkedin', 'github', 'website', 'location'])
    if (!r.contact[k]) fail(`resume.json: contact.${k} is missing`);
const need = (list, fields) => r[list].forEach((x, i) => fields.forEach(f => {
    if (!x[f]) fail(`resume.json: ${list} entry ${i + 1} is missing "${f}"`);
}));
need('skills', ['group', 'items']);
need('experience', ['role', 'company', 'date', 'bullets']);
need('projects', ['name', 'tech', 'bullets']);
need('education', ['school', 'degree', 'date']);

function fail(msg) { console.error(`\nERROR: ${msg}\n`); process.exit(1); }

/* ── Helpers ─────────────────────────────────────────────── */
const esc = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const rich = s => esc(s).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
const each = (list, fn) => (list ?? []).map(fn).join('\n');
const lis = list => each(list, b => `<li>${rich(b)}</li>`);
const url = s => esc(/^https?:\/\//.test(s) ? s : `https://${s}`);
const bare = s => esc(s.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, ''));
const ext = 'target="_blank" rel="noopener noreferrer"';
const c = r.contact;
const tel = `tel:${c.phone.replace(/[^+\d]/g, '')}`;

const ICON = {
    email: '<rect x="2" y="4" width="20" height="16" rx="2"/><path d="m2 7 8.5 6a2.5 2.5 0 0 0 3 0L22 7"/>',
    phone: '<path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"/>',
    linkedin: '<path d="M16 8a6 6 0 0 1 6 6v7h-4v-7a2 2 0 0 0-2-2 2 2 0 0 0-2 2v7h-4v-7a6 6 0 0 1 6-6z"/><rect x="2" y="9" width="4" height="12"/><circle cx="4" cy="4" r="2"/>',
    github: '<path d="M9 19c-5 1.5-5-2.5-7-3m14 6v-3.87a3.37 3.37 0 0 0-.94-2.61c3.14-.35 6.44-1.54 6.44-7A5.44 5.44 0 0 0 20 4.77 5.07 5.07 0 0 0 19.91 1S18.73.65 16 2.48a13.38 13.38 0 0 0-7 0C6.27.65 5.09 1 5.09 1A5.07 5.07 0 0 0 5 4.77a5.44 5.44 0 0 0-1.5 3.78c0 5.42 3.3 6.61 6.44 7A3.37 3.37 0 0 0 9 18.13V22"/>',
    location: '<path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"/><circle cx="12" cy="10" r="3"/>',
    website: '<circle cx="12" cy="12" r="10"/><line x1="2" y1="12" x2="22" y2="12"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/>',
};
const LINKS = {
    email: `<a href="mailto:${esc(c.email)}">${esc(c.email)}</a>`,
    phone: `<a href="${tel}">${esc(c.phone)}</a>`,
    linkedin: `<a href="${url(c.linkedin)}" ${ext}>${bare(c.linkedin)}</a>`,
    github: `<a href="${url(c.github)}" ${ext}>${bare(c.github)}</a>`,
    website: `<a href="${url(c.website)}" ${ext}>${bare(c.website)}</a>`,
    location: esc(c.location),
};

/* ── Replace the text between markers in a page ──────────── */
function fill(page, blocks) {
    let html = read(page);
    for (const [name, content] of Object.entries(blocks)) {
        const start = `<!-- resume:${name} -->`, end = `<!-- /resume:${name} -->`;
        const a = html.indexOf(start), b = html.indexOf(end);
        if (a < 0 || b < a) fail(`${page}: markers for "${name}" not found`);
        html = html.slice(0, a + start.length) + '\n' + content.trim() + '\n' + html.slice(b);
    }
    writeFileSync(file(page), html);
}

/* ── Portfolio page ──────────────────────────────────────── */
const card = (label, items) => `<div class="additional-card">
<p class="additional-label">${label}</p>
<div class="additional-items">
${each(items, i => `<span class="additional-item">${rich(i)}</span>`)}
</div>
</div>`;

const brand = href => `<a href="${href}" class="brand" aria-label="${esc(r.name)} — home">${esc(r.name)}</a>`;
fill('index.html', {
    brand: brand('#home'),
    meta: `<title>${esc(r.name)} | ${esc(r.title)}</title>
<meta name="description" content="${esc(r.searchDescription)}">
<meta name="author" content="${esc(r.name)}">
<meta property="og:type" content="website">
<meta property="og:url" content="${url(c.website)}/">
<meta property="og:title" content="${esc(r.name)} | ${esc(r.title)}">
<meta property="og:description" content="${esc(r.searchDescription)}">`,
    hero: `<h1 class="hero-name">${esc(r.name)}</h1>
<p class="hero-title">${esc(r.title)}</p>
<p class="hero-summary">${rich(r.intro)}</p>
<div class="contact-row" role="list" aria-label="Contact information">
${each(['email', 'phone', 'linkedin', 'github', 'location', 'website'], k => `<span class="contact-item" role="listitem"><svg class="contact-icon" viewBox="0 0 24 24" aria-hidden="true">${ICON[k]}</svg>${LINKS[k]}</span>`)}
</div>`,
    linkedin: `<a class="btn btn-outline" href="${url(c.linkedin)}" ${ext} id="hero-linkedin-btn" aria-label="${esc(r.name)} on LinkedIn (opens in new tab)">LinkedIn</a>`,
    photo: `<img src="${esc(r.photo)}" alt="Professional portrait of ${esc(r.name)}" class="hero-photo" width="180" height="220" loading="eager" fetchpriority="high">`,
    summary: rich(r.summary),
    skills: each(r.skills, g => `<div class="skill-group">
<span class="skill-group-label">${esc(g.group)}</span>
<div class="skill-tags" role="list" aria-label="${esc(g.group)}">
${each(g.items, i => `<span class="skill-tag${r.highlightSkills?.includes(i) ? ' highlight' : ''}" role="listitem">${esc(i)}</span>`)}
</div>
</div>`),
    experience: each(r.experience, x => `<article class="timeline-item" aria-label="${esc(x.company)} experience">
<div class="timeline-header">
<div><h3 class="timeline-title">${esc(x.role)} <span class="timeline-company">@ ${esc(x.company)}</span></h3></div>
<span class="timeline-date">${esc(x.date)}</span>
</div>
<div class="timeline-body"><ul>
${lis(x.bullets)}
</ul></div>
</article>`),
    projects: each(r.projects, p => `<article class="project-card" aria-label="${esc(p.name)} project">
<div class="project-card-header">
<h3 class="project-title">${esc(p.name)}</h3>
<div class="project-links">${p.link ? `<a href="${url(p.link)}" ${ext} class="project-link-btn" aria-label="View ${esc(p.name)}" title="View project"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON.github}</svg></a>` : ''}</div>
</div>
<div class="project-desc"><ul>
${lis(p.bullets)}
</ul></div>
<div class="project-tech" aria-label="Technologies used">
${each(p.tech, t => `<span class="tech-badge">${esc(t)}</span>`)}
</div>
</article>`),
    education: each(r.education, e => `<article class="edu-item" aria-label="${esc(e.school)}">
<div class="edu-body">
<h3 class="edu-institution">${esc(e.school)}</h3>
<p class="edu-degree">${esc(e.degree)}</p>
${each(e.details, d => `<p class="edu-detail">${rich(d)}</p>`)}
${e.cgpa ? `<span class="edu-gpa">CGPA: ${esc(e.cgpa)}</span>` : ''}
${each(e.webOnlyDetails, d => `<p class="edu-detail" style="margin-top:0.5rem; font-size:0.8rem;">${rich(d)}</p>`)}
</div>
<span class="edu-date">${esc(e.date)}</span>
</article>`),
    additional: [card('Languages', r.languages), card('Key Strengths', r.strengths), card('Availability', r.availability)].join('\n'),
    footer: `<a href="${url(c.github)}" ${ext}>GitHub</a>
<a href="${url(c.linkedin)}" ${ext}>LinkedIn</a>
<a href="mailto:${esc(c.email)}">Contact</a>`,
});

/* ── ATS page ────────────────────────────────────────────── */
const entry = (title, date, body) => `<div class="r-entry">
<div class="r-entry-header"><span class="r-entry-title">${title}</span>${date ? `<span class="r-entry-date">${esc(date)}</span>` : ''}</div>
${body}
</div>`;
const section = (title, body) => `<div class="r-section">
<h2 class="r-section-title">${title}</h2>
${body}
</div>`;
const rows = (cls, list) => `<table class="${cls}"><tbody>
${each(list, ([k, v]) => `<tr><td>${esc(k)}:</td><td>${rich(v)}</td></tr>`)}
</tbody></table>`;

fill('ats.html', {
    brand: brand('index.html'),
    title: `<title>${esc(r.name)} — ATS Resume</title>`,
    body: [
        `<h1 class="r-name">${esc(r.name.toUpperCase())}</h1>
<p class="r-title">${esc(r.title)}</p>
<div class="r-contact">
${['email', 'phone', 'linkedin', 'github', 'website', 'location'].map(k => LINKS[k]).join('\n<span class="r-sep">|</span>\n')}
</div>`,
        section('Professional Summary', `<p class="r-para">${rich(r.summary)}</p>`),
        section('Technical Skills', rows('r-skills-table', r.skills.map(g => [g.group, g.items.join(', ')]))),
        section('Work Experience', each(r.experience, x => entry(`${esc(x.role)} <span class="r-entry-company">— ${esc(x.company)}</span>`, x.date, `<ul class="r-ul">\n${lis(x.bullets)}\n</ul>`))),
        section('Project Experience', each(r.projects, p => entry(esc(p.name), '', `<p class="r-entry-tech"><span>Technologies:</span> ${esc(p.tech.join(', '))}</p>
<ul class="r-ul">\n${lis(p.bullets)}\n</ul>`))),
        section('Education', each(r.education, e => entry(esc(e.school), e.date, `<p class="r-entry-sub">${[e.degree, ...(e.details ?? [])].map(rich).join(' | ')}</p>
${e.cgpa ? `<p class="r-gpa">CGPA: ${esc(e.cgpa)}</p>` : ''}`))),
        section('Additional Information', rows('r-additional-table', [['Languages', r.languages.join(', ')], ['Strengths', r.strengths.join('; ')], ['Availability', r.availability.join('; ')]])),
    ].join('\n'),
});

/* ── Chatbot answers ─────────────────────────────────────── */
const bullets = list => list.map(i => `• ${i}`).join('<br>');
const chatLink = (href, text) => `<a href="${href}" ${ext} class="chat-link">${text} ↗</a>`;
const first = r.name.split(' ')[0];
const answers = {
    about: `<strong>${esc(r.name)}</strong><br>${esc(r.title)}<br><br>${rich(r.summary)}`,
    education: r.education.map(e => `<strong>${esc(e.school)}</strong> (${esc(e.date)})<br>${bullets([esc(e.degree), ...(e.details ?? []).map(rich), ...(e.cgpa ? [`CGPA: <strong>${esc(e.cgpa)}</strong>`] : [])])}`).join('<br><br>'),
    projects: `Here are ${esc(first)}'s featured projects:<br><br>` + r.projects.map((p, i) => `${i + 1}. <strong>${esc(p.name)}</strong><br>${bullets(p.bullets.slice(0, 2).map(rich))}`).join('<br><br>') + '<br><br><a href="#projects" class="chat-link">👉 Jump to Projects section on page</a>',
    skills: `Here is ${esc(first)}'s technical skillset:<br><br>` + bullets(r.skills.map(g => `<strong>${esc(g.group)}:</strong> ${esc(g.items.join(', '))}`)) + '<br><br><a href="#skills" class="chat-link">👉 Jump to Skills section on page</a>',
    experience: r.experience.map(x => `<strong>${esc(x.role)} | ${esc(x.company)}</strong> (${esc(x.date)})<br>${bullets(x.bullets.slice(0, 3).map(rich))}`).join('<br><br>'),
    resume: `You can access ${esc(first)}'s resume directly:<br><br>• <a href="${PDF}" download="Azmin_Hassan_Resume.pdf" class="chat-link">📥 <strong>Download PDF Resume</strong></a><br>• ${chatLink('ats.html', '📄 <strong>Open ATS-Friendly Version</strong>')}`,
    roles: `${esc(first)} is actively pursuing opportunities in:<br><br>${bullets(r.targetRoles.map(esc))}<br><br>${r.availability.map(rich).join('. ')}.`,
    contact: `You can reach ${esc(first)} directly via:<br><br>${bullets([
        `<strong>Email:</strong> <a href="mailto:${esc(c.email)}" class="chat-link">${esc(c.email)}</a>`,
        `<strong>Phone / WhatsApp:</strong> <a href="${tel}" class="chat-link">${esc(c.phone)}</a>`,
        `<strong>LinkedIn:</strong> ${chatLink(url(c.linkedin), bare(c.linkedin))}`,
        `<strong>GitHub:</strong> ${chatLink(url(c.github), bare(c.github))}`,
        `<strong>Location:</strong> ${esc(c.location)}`])}`,
};
writeFileSync(file('chat-answers.js'), `// GENERATED from resume.json by scripts/build.mjs. Do not edit.\nwindow.RESUME_ANSWERS = ${JSON.stringify(answers, null, 2)};\n`);

/* ── Designed resume (the PDF) ───────────────────────────── */
const opt = r.pdf ?? {};
const svg = k => `<svg viewBox="0 0 24 24">${ICON[k]}</svg>`;
const [firstName, ...rest] = r.name.split(' ');
writeFileSync(file('resume.html'), read('scripts/resume-template.html')
    .replace(/\{\{(\w+)\}\}/g, (_, k) => ({
        name: esc(r.name),
        nameHtml: `<b>${esc(firstName)}</b> ${esc(rest.join(' '))}`,
        title: esc(r.title),
        photo: esc(r.photo),
        contact: each(['phone', 'email', 'linkedin', 'github', 'website', 'location'], k => `<p>${svg(k)}<span>${k === 'website' ? LINKS[k].replace(url(c.website), '$&/?ref=pdf') : LINKS[k]}</span></p>`), // the dashboard shows who came from the PDF
        education: each(r.education, e => `<div class="edu"><h3>${esc(e.school)}</h3><p class="when">${esc(e.date)}</p><p>${esc(e.degree)}</p>${e.cgpa ? `<p><b>CGPA: ${esc(e.cgpa)}</b></p>` : ''}</div>`),
        skills: each(r.skills, g => `<p><b>${esc(g.group)}:</b> ${esc(g.items.join(', '))}</p>`),
        languages: lis(r.languages),
        summary: rich(r.summary),
        experience: each(r.experience, x => `<div class="job"><div class="row"><h3>${esc(x.role)}</h3><span class="when">${esc(x.date)}</span></div><p class="org">${esc(x.company)}</p><ul>${lis(x.bullets.slice(0, opt.maxBulletsPerJob ?? 3))}</ul></div>`),
        projects: each(r.projects, p => `<div class="proj"><h3>${esc(p.name)}</h3><p class="tech">${esc(p.tech.join(' · '))}</p><ul>${lis(p.bullets.slice(0, opt.maxBulletsPerProject ?? 2))}</ul></div>`),
        references: opt.references?.length ? `<section class="band"><h2>Reference</h2>${each(opt.references, x => `<p><b>${esc(x.name)}</b> — ${esc(x.detail)}${x.link ? `<br><a href="${url(x.link)}">${bare(x.link)}</a>` : ''}</p>`)}</section>` : '',
    })[k] ?? fail(`resume-template.html: unknown {{${k}}}`)));

console.log('Built index.html, ats.html, chat-answers.js, resume.html');
if (process.argv.includes('--no-pdf')) process.exit(0);

/* ── Print the PDF and preview image with Chrome ─────────── */
const chrome = [process.env.CHROME_PATH,
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    '/usr/bin/google-chrome', '/usr/bin/chromium',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(p => p && existsSync(p));
if (!chrome) fail('Google Chrome not found. Install it or set CHROME_PATH.');

const profile = mkdtempSync(path.join(tmpdir(), 'resume-'));
const page = pathToFileURL(file('resume.html')).href;
const run = (out, ...args) => {
    rmSync(file(out), { force: true });
    execFileSync(chrome, ['--headless=new', '--disable-gpu', ...(process.env.CI ? ['--no-sandbox'] : []),
        `--user-data-dir=${profile}`, '--virtual-time-budget=10000', ...args, page], { stdio: 'pipe', timeout: 90000 });
    if (!existsSync(file(out)) || statSync(file(out)).size < 5000) fail(`Chrome did not create ${out}`);
};
try {
    run(PDF, '--no-pdf-header-footer', `--print-to-pdf=${file(PDF)}`);
    run(PREVIEW, '--hide-scrollbars', '--window-size=794,1123', '--force-device-scale-factor=2', `--screenshot=${file(PREVIEW)}`);
} finally {
    try { rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* temp folder */ }
}
const pages = (readFileSync(file(PDF), 'latin1').match(/\/Type\s*\/Page\b/g) ?? []).length;
console.log(`Built ${PDF} (${pages} page${pages === 1 ? '' : 's'}) and ${PREVIEW}`);
if (pages > 1) console.log(`${process.env.CI ? '::warning::' : 'WARNING: '}The PDF is ${pages} pages. Shorten the text or lower pdf.maxBullets* in resume.json to fit one page.`);
