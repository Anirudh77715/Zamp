// Refreshes the stored EIA weekly diesel snapshot (src/data/eia_diesel_weekly.json).
//
//   npm run refresh-diesel                     fetch the EIA history page, merge, write if valid
//   npm run refresh-diesel -- --dry-run        fetch and report, write nothing
//   npm run refresh-diesel -- --keep-weeks 260 keep more history (default: the latest 104 weeks)
//   npm run refresh-diesel -- --from-file x.html --out y.json   parse a saved copy of the page (offline)
//
// This is the only place the app goes online, and only when you run it. Invoice processing always uses the
// stored snapshot, so a run can be replayed and audited against the exact values it saw.
// Source: U.S. Energy Information Administration, public domain. The vendor fuel tables stay fictional.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SNAPSHOT = path.join(__dirname, '..', 'src', 'data', 'eia_diesel_weekly.json');
const args = process.argv.slice(2);
const opt = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : null;
};
const dryRun = args.includes('--dry-run');
const outPath = opt('--out') || SNAPSHOT;
const keepWeeks = Math.max(52, Number(opt('--keep-weeks')) || 104);

const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const pad = (n) => String(n).padStart(2, '0');

/** Text of each table row: cells split on tags, entities decoded, blanks dropped. */
function rowsOf(html) {
  return html
    .split(/<tr[\s>]/i)
    .slice(1)
    .map((row) =>
      row
        .split(/<\/t[dh]>/i)
        .map((cell) => cell.replace(/<[^>]*>/g, ' ').replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').replace(/\s+/g, ' ').trim())
        .filter(Boolean)
    );
}

/** Parses "2026-Nov | 11/02 | 6.292 | 11/09 | 6.127 ..." rows into [{ week, price }]. */
export function parseEiaWeekly(html) {
  const weeks = new Map();
  for (const cells of rowsOf(html)) {
    const head = cells[0] && cells[0].match(/^(\d{4})-([A-Za-z]{3})$/);
    if (!head) continue;
    const rowYear = Number(head[1]);
    const rowMonth = MONTHS[head[2].toLowerCase()];
    if (!rowMonth) continue;
    for (let i = 1; i + 1 < cells.length; i += 2) {
      const d = cells[i].match(/^(\d{1,2})\/(\d{1,2})$/);
      const price = Number(cells[i + 1]);
      if (!d || !Number.isFinite(price)) continue;
      const m = Number(d[1]);
      const year = m - rowMonth > 6 ? rowYear - 1 : rowMonth - m > 6 ? rowYear + 1 : rowYear;
      weeks.set(`${year}-${pad(m)}-${pad(Number(d[2]))}`, price);
    }
  }
  return [...weeks.entries()].map(([week, price]) => ({ week, price })).sort((a, b) => (a.week < b.week ? -1 : 1));
}

function usDateToIso(text) {
  const m = text && text.match(/(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  return m ? `${m[3]}-${pad(m[1])}-${pad(m[2])}` : null;
}

function validate(weeks, existing) {
  const problems = [];
  if (weeks.length < 52) problems.push(`only ${weeks.length} weeks parsed (expected at least 52)`);
  for (const w of weeks) {
    if (new Date(`${w.week}T00:00:00Z`).getUTCDay() !== 1) problems.push(`${w.week} is not a Monday`);
    if (!(w.price > 0.5 && w.price < 20)) problems.push(`${w.week} has an implausible price ${w.price}`);
  }
  const lastOld = existing && existing.weeks.length ? existing.weeks[existing.weeks.length - 1].week : null;
  const lastNew = weeks.length ? weeks[weeks.length - 1].week : null;
  if (lastOld && lastNew && lastNew < lastOld) problems.push(`latest parsed week ${lastNew} is older than the stored ${lastOld}`);
  return problems.slice(0, 8);
}

async function main() {
  const existing = fs.existsSync(SNAPSHOT) ? JSON.parse(fs.readFileSync(SNAPSHOT, 'utf8')) : null;
  const url = (existing && existing.source.url) || 'https://www.eia.gov/dnav/pet/hist/LeafHandler.ashx?n=PET&s=EMD_EPD2D_PTE_NUS_DPG&f=W';
  const fromFile = opt('--from-file');
  let html;
  if (fromFile) {
    html = fs.readFileSync(fromFile, 'utf8');
  } else {
    console.log(`Fetching ${url}`);
    const res = await fetch(url, { headers: { 'User-Agent': 'freight-invoice-review-desk (demo snapshot refresh)' } });
    if (!res.ok) throw new Error(`EIA returned HTTP ${res.status}; the snapshot was not changed.`);
    html = await res.text();
  }

  const parsed = parseEiaWeekly(html);
  const problems = validate(parsed, existing);
  if (problems.length) {
    console.error(`Not writing the snapshot:\n  - ${problems.join('\n  - ')}`);
    process.exitCode = 1;
    return;
  }

  // Keep older stored weeks the page no longer lists; take the page's value where both exist (EIA may revise).
  const merged = new Map((existing ? existing.weeks : []).map((w) => [w.week, w.price]));
  let revised = 0;
  for (const w of parsed) {
    if (merged.has(w.week) && merged.get(w.week) !== w.price) revised += 1;
    merged.set(w.week, w.price);
  }
  const weeks = [...merged.entries()]
    .map(([week, price]) => ({ week, price }))
    .sort((a, b) => (a.week < b.week ? -1 : 1))
    .slice(-keepWeeks);
  const releaseDate = usDateToIso((html.match(/Release Date:\s*([\d/]+)/i) || [])[1]);
  const nextReleaseDate = usDateToIso((html.match(/Next Release Date:\s*([\d/]+)/i) || [])[1]);
  const added = weeks.length - (existing ? existing.weeks.length : 0);
  const snapshot = {
    ...(existing || {}),
    source: {
      ...(existing ? existing.source : {}),
      url,
      releaseDate: releaseDate || (existing && existing.source.releaseDate) || null,
      nextReleaseDate: nextReleaseDate || null,
      retrievedAt: new Date().toISOString().slice(0, 10),
    },
    weeks,
  };
  const last = weeks[weeks.length - 1];
  console.log(`Parsed ${parsed.length} weeks; keeping the latest ${weeks.length} (${added >= 0 ? `${added} more` : `${-added} fewer`} than stored), ${revised} revised. Latest: week of ${last.week} = $${last.price.toFixed(3)}/gal (release ${snapshot.source.releaseDate}).`);
  if (dryRun) {
    console.log('Dry run: nothing written.');
    return;
  }
  fs.writeFileSync(outPath, JSON.stringify(snapshot, null, 2) + '\n');
  console.log(`Wrote ${outPath}. Restart the server to use it; earlier runs keep the values they recorded.`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err.message || err);
    process.exitCode = 1;
  });
}
