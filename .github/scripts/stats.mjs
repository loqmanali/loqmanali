// spec: PR-01. Self-hosted profile stats cards. Node 20+, standard library only.
// Usage: GITHUB_TOKEN=... [GH_LOGIN=loqmanali] node .github/scripts/stats.mjs [--selftest]
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'assets');
const FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI','Noto Sans',Helvetica,Arial,sans-serif";

// ---------- pure logic (self-tested) ----------
const dayMs = 86400000;
const iso = (ms) => new Date(ms).toISOString().slice(0, 10);
const ms = (d) => Date.parse(d + 'T00:00:00Z');

/** days: [{date:'YYYY-MM-DD', count}] (any order). today: 'YYYY-MM-DD' (UTC). */
export function streaks(days, today) {
  const map = new Map(days.map((d) => [d.date, d.count]));
  const has = (d) => (map.get(d) ?? 0) > 0;
  // current: ends today, or yesterday when today is still 0
  let end = has(today) ? today : iso(ms(today) - dayMs);
  const current = { length: 0, start: null, end: null };
  if (has(end)) {
    let start = end;
    while (has(iso(ms(start) - dayMs))) start = iso(ms(start) - dayMs);
    current.length = (ms(end) - ms(start)) / dayMs + 1;
    current.start = start;
    current.end = end;
  }
  // longest: scan sorted dates
  const dates = [...map.keys()].sort();
  const longest = { length: 0, start: null, end: null };
  let runStart = null, prev = null;
  for (const d of dates) {
    if (!has(d)) { runStart = null; prev = null; continue; }
    if (prev !== null && ms(d) - ms(prev) === dayMs) { /* continue run */ } else runStart = d;
    prev = d;
    const len = (ms(d) - ms(runStart)) / dayMs + 1;
    if (len > longest.length) { longest.length = len; longest.start = runStart; longest.end = d; }
  }
  return { current, longest };
}

export function topLanguages(repos, n = 5) {
  const sizes = new Map();
  for (const r of repos) for (const e of r.languages?.edges ?? []) sizes.set(e.node.name, (sizes.get(e.node.name) ?? 0) + e.size);
  const top = [...sizes.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, n);
  const sum = top.reduce((s, [, v]) => s + v, 0);
  return top.map(([name, size]) => ({ name, size, pct: sum ? (size / sum) * 100 : 0 }));
}

function selftest() {
  const cal = (spec) => spec.map(([date, count]) => ({ date, count }));
  // today (Dec 5) has 0, but Dec 2..4 continue: streak must be 3 ending yesterday
  let r = streaks(cal([['2026-11-28', 2], ['2026-11-29', 0], ['2026-11-30', 1], ['2026-12-01', 0], ['2026-12-02', 4], ['2026-12-03', 1], ['2026-12-04', 2], ['2026-12-05', 0]]), '2026-12-05');
  assert.deepEqual(r.current, { length: 3, start: '2026-12-02', end: '2026-12-04' });
  assert.deepEqual(r.longest, { length: 3, start: '2026-12-02', end: '2026-12-04' });
  // today has contributions: streak includes today
  r = streaks(cal([['2026-12-03', 1], ['2026-12-04', 1], ['2026-12-05', 2]]), '2026-12-05');
  assert.deepEqual(r.current, { length: 3, start: '2026-12-03', end: '2026-12-05' });
  // yesterday also 0: current streak is 0, longest is kept from the past
  r = streaks(cal([['2026-12-01', 1], ['2026-12-02', 1], ['2026-12-03', 0], ['2026-12-04', 0], ['2026-12-05', 0]]), '2026-12-05');
  assert.equal(r.current.length, 0);
  assert.deepEqual(r.longest, { length: 2, start: '2026-12-01', end: '2026-12-02' });
  // languages: sizes summed across repos, top-N shares of the top-N total
  const l = topLanguages([{ languages: { edges: [{ size: 300, node: { name: 'Dart' } }, { size: 100, node: { name: 'C++' } }] } }, { languages: { edges: [{ size: 100, node: { name: 'Dart' } }] } }], 2);
  assert.deepEqual(l.map((x) => [x.name, x.size, x.pct]), [['Dart', 400, 80], ['C++', 100, 20]]);
  console.log('selftest ok: 3 streak cases and 1 language case passed');
}

// ---------- GitHub API ----------
async function gql(token, query, variables) {
  const res = await fetch('https://api.github.com/graphql', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'User-Agent': 'profile-stats' },
    body: JSON.stringify({ query, variables }),
  });
  if (!res.ok) throw new Error(`GitHub API HTTP ${res.status} ${res.statusText}`);
  const body = await res.json();
  if (body.errors?.length) throw new Error('GitHub API error: ' + body.errors.map((e) => e.message).join('; '));
  return body.data;
}

async function collect(token, login) {
  const u = await gql(token, 'query($l:String!){user(login:$l){createdAt}}', { l: login });
  if (!u.user) throw new Error(`user "${login}" not found`);
  const created = new Date(u.user.createdAt);
  const now = new Date();
  const days = [];
  let total = 0;
  for (let y = created.getUTCFullYear(); y <= now.getUTCFullYear(); y++) {
    const from = new Date(Math.max(created.getTime(), Date.UTC(y, 0, 1)));
    const to = new Date(Math.min(now.getTime(), Date.UTC(y, 11, 31, 23, 59, 59)));
    const d = await gql(token, 'query($l:String!,$f:DateTime!,$t:DateTime!){user(login:$l){contributionsCollection(from:$f,to:$t){contributionCalendar{totalContributions weeks{contributionDays{date contributionCount}}}}}}', { l: login, f: from.toISOString(), t: to.toISOString() });
    const cal = d.user.contributionsCollection.contributionCalendar;
    total += cal.totalContributions;
    for (const w of cal.weeks) for (const x of w.contributionDays) days.push({ date: x.date, count: x.contributionCount });
  }
  // calendar weeks overlap at year edges: de-duplicate by date (counts for a date are identical in both windows' overlap only when fully inside; keep the max)
  const byDate = new Map();
  for (const x of days) byDate.set(x.date, Math.max(byDate.get(x.date) ?? 0, x.count));
  const repos = [];
  let after = null;
  for (;;) {
    const d = await gql(token, 'query($l:String!,$a:String){user(login:$l){repositories(first:100,after:$a,ownerAffiliations:OWNER,isFork:false,privacy:PUBLIC){nodes{languages(first:10,orderBy:{field:SIZE,direction:DESC}){edges{size node{name}}}} pageInfo{hasNextPage endCursor}}}}', { l: login, a: after });
    const r = d.user.repositories;
    repos.push(...r.nodes);
    if (!r.pageInfo.hasNextPage) break;
    after = r.pageInfo.endCursor;
  }
  return { total, firstYear: created.getUTCFullYear(), lastYear: now.getUTCFullYear(), days: [...byDate].map(([date, count]) => ({ date, count })), today: iso(now.getTime()), languages: topLanguages(repos) };
}

// ---------- drawing ----------
const THEMES = {
  light: { ground: '#ffffff', border: '#d0d7de', text: '#1f2328', muted: '#59636e', blue: '#0550ae', orange: '#953800', bars: ['#0550ae', '#953800', '#0c6a7a', '#7a3fc4', '#17703f'] },
  dark: { ground: '#0d1117', border: '#30363d', text: '#e6edf3', muted: '#9198a1', blue: '#79c0ff', orange: '#ffa657', bars: ['#79c0ff', '#ffa657', '#56d4dd', '#d2a8ff', '#7ee787'] },
};
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const fmt = (d, year) => { const [y, m, dd] = d.split('-'); return `${MON[+m - 1]} ${+dd}${year ? ', ' + y : ''}`; };
const range = (s, e) => (s ? `${fmt(s, s.slice(0, 4) !== e.slice(0, 4))} – ${fmt(e, false)}` : 'No active streak');

function card(t, { title, number, numberColor, label, line }) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 270 130" width="270" height="130" role="img" font-family="${FONT}">
<title>${esc(title)}</title>
<rect x="1" y="1" width="268" height="128" rx="10" fill="${t.ground}" stroke="${t.border}" stroke-width="2"/>
<text x="20" y="66" font-size="46" font-weight="700" fill="${numberColor}">${esc(number)}</text>
<text x="20" y="92" font-size="14" font-weight="600" fill="${t.text}">${esc(label)}</text>
<text x="20" y="112" font-size="12" fill="${t.muted}">${esc(line)}</text>
</svg>
`;
}

function languagesCard(t, langs) {
  const rows = Math.max(langs.length, 1);
  const h = 100 + rows * 22;
  let x = 20;
  const W = 230, GAP = 2;
  const inner = W - GAP * (langs.length - 1);
  const segs = langs.map((l, i) => {
    const w = Math.max(2, (inner * l.pct) / 100);
    const s = `<rect x="${x.toFixed(1)}" y="46" width="${w.toFixed(1)}" height="10" fill="${t.bars[i]}"/>`;
    x += w + GAP;
    return s;
  }).join('\n');
  const legend = langs.map((l, i) => `<rect x="20" y="${75 + i * 22}" width="10" height="10" rx="2" fill="${t.bars[i]}"/>
<text x="38" y="${85 + i * 22}" font-size="14" fill="${t.text}">${esc(l.name)}</text>
<text x="250" y="${85 + i * 22}" font-size="14" text-anchor="end" fill="${t.muted}">${l.pct.toFixed(1)}%</text>`).join('\n');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 270 ${h}" width="270" height="${h}" role="img" font-family="${FONT}">
<title>${esc('Top languages: ' + langs.map((l) => `${l.name} ${l.pct.toFixed(1)}%`).join(', '))}</title>
<rect x="1" y="1" width="268" height="${h - 2}" rx="10" fill="${t.ground}" stroke="${t.border}" stroke-width="2"/>
<text x="20" y="32" font-size="14" font-weight="600" fill="${t.text}">Top languages</text>
${segs}
${legend}
<text x="20" y="${h - 10}" font-size="12" fill="${t.muted}">Share of the top ${langs.length}, public repos</text>
</svg>
`;
}

function writeIfChanged(file, content) {
  if (fs.existsSync(file) && fs.readFileSync(file, 'utf8') === content) return false;
  fs.writeFileSync(file, content);
  return true;
}

async function main() {
  const token = process.env.GITHUB_TOKEN;
  if (!token) throw new Error('GITHUB_TOKEN is not set');
  const login = process.env.GH_LOGIN || 'loqmanali';
  const d = await collect(token, login);
  const { current, longest } = streaks(d.days, d.today);
  const nf = new Intl.NumberFormat('en-US');
  fs.mkdirSync(OUT, { recursive: true });
  let changed = 0;
  for (const [name, t] of Object.entries(THEMES)) {
    const files = {
      [`stats-contributions-${name}.svg`]: card(t, { title: `Total contributions: ${nf.format(d.total)}`, number: nf.format(d.total), numberColor: t.blue, label: 'Total contributions', line: `${d.firstYear} – ${d.lastYear}` }),
      [`stats-streak-${name}.svg`]: card(t, { title: `Current streak: ${current.length} days`, number: `${current.length} days`, numberColor: t.orange, label: 'Current streak', line: range(current.start, current.end) }),
      [`stats-longest-${name}.svg`]: card(t, { title: `Longest streak: ${longest.length} days`, number: `${longest.length} days`, numberColor: t.blue, label: 'Longest streak', line: range(longest.start, longest.end) }),
      [`stats-languages-${name}.svg`]: languagesCard(t, d.languages),
    };
    for (const [f, c] of Object.entries(files)) if (writeIfChanged(path.join(OUT, f), c)) changed++;
  }
  console.log(`login ${login}: total ${d.total}, current streak ${current.length} (${current.start ?? '-'} to ${current.end ?? '-'}), longest ${longest.length} (${longest.start} to ${longest.end})`);
  console.log('languages: ' + d.languages.map((l) => `${l.name} ${l.pct.toFixed(1)}%`).join(', '));
  console.log(`${changed} file(s) written, ${8 - changed} unchanged`);
}

if (process.argv.includes('--selftest')) selftest();
else main().catch((e) => { console.error('stats.mjs failed: ' + e.message); process.exit(1); });
