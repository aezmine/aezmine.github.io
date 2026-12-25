// Copies the resume saved from the admin page (Firestore) into resume.json,
// but only when that save is newer than the last one already copied.
import { readFileSync, writeFileSync } from 'node:fs';
const target = new URL('../resume.json', import.meta.url);
const source = process.env.RESUME_DB_URL ||
    'https://firestore.googleapis.com/v1/projects/portfolio-v001/databases/(default)/documents/portfolio_config/resume';

const res = await fetch(source, { signal: AbortSignal.timeout(20000) });
if (res.status === 404) { console.log('Nothing saved from the admin page yet.'); process.exit(0); }
if (!res.ok) throw new Error(`Could not read the database: HTTP ${res.status}`);
const { fields } = await res.json();
const savedAt = Number(fields.savedAt.integerValue ?? fields.savedAt.doubleValue);
const current = JSON.parse(readFileSync(target, 'utf8'));
if (!(savedAt > (current.lastDatabaseSave ?? 0))) { console.log('Already up to date with the database.'); process.exit(0); }

const data = JSON.parse(fields.json.stringValue);
data.lastDatabaseSave = savedAt;
writeFileSync(target, JSON.stringify(data, null, 2) + '\n');
console.log(`Pulled the database save from ${new Date(savedAt).toISOString()}`);
