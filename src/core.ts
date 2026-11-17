// Pure core for restaurant-health-inspection-scores-mcp. The only I/O is keyless GET reads of four city open data
// portals, done through an injected fetchText.
//
// Sources (public, no key, checked 2026-11-17 with max(inspection date) queries):
//   New York City  https://data.cityofnewyork.us/resource/43nn-pn8j.json  DOHMH Restaurant Inspection Results (Socrata).
//                  One row per violation; score (points, lower is better), grade A/B/C/N/P/Z, action, critical_flag.
//                  Newest inspection 2026-11-14, 295,040 rows.
//   Chicago        https://data.cityofchicago.org/resource/4ijn-s7e5.json  CDPH Food Inspections (Socrata). One row per
//                  inspection; results Pass / Pass w/ Conditions / Fail / ...; violations joined with " | ". Newest 2026-11-13.
//   Austin         https://data.austintexas.gov/resource/ecmv-9xxi.json   Food Establishment Inspection Scores (Socrata), last
//                  3 years, one row per inspection, score out of 100 (higher is better), no violation detail. Newest 2026-10-23.
//   Boston         https://data.boston.gov/api/3/action/datastore_search_sql  Food Establishment Inspections (CKAN resource
//                  4582bec6-2b4f-4f9e-bc55-cbaa73117f4c). One row per violation; result codes HE_Pass, HE_Fail, ...;
//                  viol_level * / ** / ***. Newest 2026-11-13.
// Checked and left out because they stopped updating: Montgomery County MD (newest 2024-10-03), Dallas (2024-02-29),
// San Francisco (2019-11-28). King County WA answered 403 "You must be logged in".
import type { FetchText } from './types.js';

export const REPO = 'restaurant-health-inspection-scores-mcp';
export const SITE = 'https://www.mcpstamp.com';
export const UTM = `utm_source=mcp&utm_medium=${REPO}`;
export const more = () => `${SITE}/servers/?${UTM}`;
const TTL = 3600;

export class InputError extends Error {}
export class UpstreamError extends Error {}

export type CityKey = 'nyc' | 'chicago' | 'austin' | 'boston';
export const CITY_KEYS: CityKey[] = ['nyc', 'chicago', 'austin', 'boston'];

export const BOSTON_RESOURCE = '4582bec6-2b4f-4f9e-bc55-cbaa73117f4c';
export const ENDPOINTS: Record<CityKey, string> = {
  nyc: 'https://data.cityofnewyork.us/resource/43nn-pn8j.json',
  chicago: 'https://data.cityofchicago.org/resource/4ijn-s7e5.json',
  austin: 'https://data.austintexas.gov/resource/ecmv-9xxi.json',
  boston: 'https://data.boston.gov/api/3/action/datastore_search_sql',
};

export const CITIES: Record<CityKey, {
  key: CityKey; name: string; state: string; agency: string; dataset: string; page: string; scale: string; detail: string; zip_prefixes: string[];
}> = {
  nyc: {
    key: 'nyc', name: 'New York City', state: 'NY', agency: 'NYC Department of Health and Mental Hygiene (DOHMH)',
    dataset: 'DOHMH New York City Restaurant Inspection Results', page: 'https://data.cityofnewyork.us/d/43nn-pn8j',
    scale: 'Points for violations, lower is better: 0-13 is an A, 14-27 a B, 28 or more a C. An A can be given on the initial inspection; otherwise the letter comes from the re-inspection. Z or P means grade pending, N not yet graded.',
    detail: 'Score, letter grade, every cited violation (critical or not) and closures by the Health Department.',
    zip_prefixes: ['100', '101', '102', '103', '104', '110', '111', '112', '113', '114', '116'],
  },
  chicago: {
    key: 'chicago', name: 'Chicago', state: 'IL', agency: 'Chicago Department of Public Health (CDPH)',
    dataset: 'Chicago Food Inspections', page: 'https://data.cityofchicago.org/d/4ijn-s7e5',
    scale: 'No score: Pass, Pass w/ Conditions (critical or serious violations corrected during the inspection) or Fail. Establishments are risk-ranked 1 (high) to 3 (low) for how often they are inspected.',
    detail: 'Result, inspection type, risk level and the inspector\'s violation notes.',
    zip_prefixes: ['606', '607', '608'],
  },
  austin: {
    key: 'austin', name: 'Austin', state: 'TX', agency: 'Austin Public Health, Environmental Health Services',
    dataset: 'Food Establishment Inspection Scores (last 3 years)', page: 'https://data.austintexas.gov/d/ecmv-9xxi',
    scale: 'Score out of 100, higher is better: 90 and up green, 70-89 yellow, under 70 red (failing).',
    detail: 'Score and inspection type only; the open dataset has no violation list. It is published with a lag of a few weeks. It also covers the rest of Travis County that Austin Public Health inspects (Pflugerville, Lakeway, Bee Cave, Manor, West Lake Hills and others).',
    zip_prefixes: ['786', '787'],
  },
  boston: {
    key: 'boston', name: 'Boston', state: 'MA', agency: 'Boston Inspectional Services, Health Division',
    dataset: 'Food Establishment Inspections', page: 'https://data.boston.gov/dataset/food-establishment-inspections',
    scale: 'Pass or fail by inspection. Violations are marked * (core), ** (priority foundation) or *** (priority, the most serious). Result codes include HE_Pass, HE_Fail, HE_FailExt (failed, given time to correct) and HE_VolClos (voluntary closure).',
    detail: 'Result code, each violation with its level and status, and the inspector\'s comments.',
    zip_prefixes: ['021', '022'],
  },
};

const SOURCE: Record<CityKey, string> = {
  nyc: 'NYC DOHMH Restaurant Inspection Results, NYC Open Data, https://data.cityofnewyork.us/d/43nn-pn8j',
  chicago: 'Chicago Department of Public Health Food Inspections, Chicago Data Portal, https://data.cityofchicago.org/d/4ijn-s7e5',
  austin: 'Austin Public Health Food Establishment Inspection Scores, City of Austin Open Data, https://data.austintexas.gov/d/ecmv-9xxi',
  boston: 'Boston Inspectional Services Food Establishment Inspections, Analyze Boston, https://data.boston.gov/dataset/food-establishment-inspections',
};

// ---------- input helpers ----------
const NYC_BOROS: Record<string, string> = {
  manhattan: 'Manhattan', brooklyn: 'Brooklyn', queens: 'Queens', bronx: 'Bronx', 'the bronx': 'Bronx', 'staten island': 'Staten Island',
};
const BOSTON_PLACES = ['boston', 'dorchester', 'roxbury', 'jamaica plain', 'south boston', 'east boston', 'charlestown', 'allston', 'brighton',
  'back bay', 'roslindale', 'west roxbury', 'mattapan', 'hyde park', 'fenway', 'south end', 'north end', 'beacon hill', 'mission hill', 'seaport'];

export interface Where { city: CityKey; boro?: string }

/** City name, borough or neighbourhood -> city key (and NYC borough). Unknown -> InputError. */
export function resolveCity(input: string): Where {
  const s = input.toLowerCase().replace(/[.,]/g, ' ').replace(/\b(city of|usa|us)\b/g, ' ')
    .replace(/\s+(ny|nyc ny|il|illinois|tx|texas|ma|massachusetts|new york state)$/, '').replace(/\s+/g, ' ').trim();
  if (['nyc', 'new york', 'new york city', 'ny', 'manhattan ny'].includes(s)) return { city: 'nyc' };
  if (NYC_BOROS[s]) return { city: 'nyc', boro: NYC_BOROS[s] };
  if (['chicago', 'chi'].includes(s)) return { city: 'chicago' };
  if (s === 'austin') return { city: 'austin' };
  if (BOSTON_PLACES.includes(s)) return { city: 'boston' };
  throw new InputError(`"${input}" is not covered. Covered: New York City (and its five boroughs), Chicago, Austin and Boston.`);
}

/** Five-digit ZIP -> city by prefix, or InputError. */
export function cityForZip(zip: string): CityKey {
  for (const k of CITY_KEYS) if (CITIES[k].zip_prefixes.some((p) => zip.startsWith(p))) return k;
  throw new InputError(`ZIP ${zip} is not in a covered city (New York City, Chicago, Austin, Boston).`);
}

export function cleanZip(z: unknown): string | undefined {
  if (z === undefined || z === null || z === '') return undefined;
  const m = /^\s*(\d{5})(?:-\d{4})?\s*$/.exec(String(z).padStart(5, '0'));
  if (!m) throw new InputError(`ZIP "${z}" must be 5 digits.`);
  return m[1];
}

/** City and/or ZIP -> where. A ZIP outside the named city is an InputError. */
export function resolveWhere(city?: string, zip?: string): Where | null {
  const w = city ? resolveCity(city) : null;
  if (zip) {
    const zc = cityForZip(zip);
    if (w && w.city !== zc) throw new InputError(`ZIP ${zip} is in ${CITIES[zc].name}, not ${CITIES[w.city].name}.`);
    return w ?? { city: zc };
  }
  return w;
}

const STOP = new Set(['THE', 'AND', 'OF', 'RESTAURANT', 'INC', 'LLC', 'CORP', 'CO', 'NYC', 'BAR', 'GRILL', 'CAFE', 'KITCHEN']);
/** Name -> up to 4 upper-case alphanumeric tokens for LIKE filters. Generic words are dropped when something else remains. */
export function nameTokens(name: string): string[] {
  const all = name.toUpperCase().replace(/[’']/g, "'").split(/[^A-Z0-9]+/).filter((t) => t.length >= 2);
  const kept = all.filter((t) => !STOP.has(t));
  const use = kept.length ? kept : all;
  if (!use.length) throw new InputError(`Name "${name}" needs at least one word of 2 or more letters or digits.`);
  return [...new Set(use)].sort((a, b) => b.length - a.length).slice(0, 4);
}
/** SQL/SoQL string literal. Tokens are already alphanumeric; this also guards ids and ZIPs. */
export const lit = (s: string) => `'${s.replace(/'/g, "''")}'`;
const norm = (s: unknown) => String(s ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');

/** 3 exact, 2 starts with, 1.5 contains, 1 token match. */
export function matchScore(query: string, ...names: unknown[]): number {
  const q = norm(query);
  let best = 1;
  for (const n of names) {
    const v = norm(n);
    if (!v) continue;
    if (v === q) best = Math.max(best, 3);
    else if (v.startsWith(q)) best = Math.max(best, 2);
    else if (v.includes(q)) best = Math.max(best, 1.5);
  }
  return best;
}

export function socrata(city: Exclude<CityKey, 'boston'>, params: Record<string, string | number>): string {
  const u = new URL(ENDPOINTS[city]);
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, String(v));
  return u.toString();
}
export function bostonSql(sql: string): string {
  const u = new URL(ENDPOINTS.boston);
  u.searchParams.set('sql', sql);
  return u.toString();
}
const BT = `"${BOSTON_RESOURCE}"`;

async function getJson(fetchText: FetchText, url: string, city: CityKey): Promise<any> {
  let body: string;
  try {
    body = await fetchText(url, { cacheTtl: TTL, timeoutMs: 20000 });
  } catch (e) {
    throw new UpstreamError(`${CITIES[city].name} open data portal did not answer (${(e as Error).message}).`);
  }
  let doc: any;
  try { doc = JSON.parse(body); } catch { throw new UpstreamError(`${CITIES[city].name} open data portal returned something that is not JSON.`); }
  if (city === 'boston') {
    if (!doc || doc.success !== true || !Array.isArray(doc.result?.records)) throw new UpstreamError(`Boston open data query failed: ${JSON.stringify(doc?.error ?? doc).slice(0, 200)}`);
    return doc.result.records;
  }
  if (!Array.isArray(doc)) throw new UpstreamError(`${CITIES[city].name} open data query failed: ${String(doc?.message ?? JSON.stringify(doc)).slice(0, 200)}`);
  return doc;
}

// ---------- dates and numbers ----------
const ymd = (s: unknown) => (typeof s === 'string' && /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : null);
const BOS_FMT = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' });
/** Boston "2026-07-15 19:48:17+00" (UTC) -> local date "2026-07-15". */
export function bostonDate(s: unknown): string | null {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}/.test(s)) return null;
  const d = new Date(s.replace(' ', 'T').replace(/\+00$/, 'Z'));
  return Number.isNaN(d.getTime()) ? s.slice(0, 10) : BOS_FMT.format(d);
}
const toNum = (v: unknown) => (v === null || v === undefined || v === '' || Number.isNaN(Number(v)) ? null : Number(v));
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const today = (now: Date) => now.toISOString().slice(0, 10);
const title = (s: unknown) => String(s ?? '').toLowerCase().replace(/\s+/g, ' ').trim().replace(/(^|[\s\-/(&])([a-z])/g, (_m, a, b) => a + b.toUpperCase())
  .replace(/'S\b/g, "'s").replace(/\b(Ii|Iii|Iv|Vi|Vii|Viii|Ix|Xi|Xii)\b/g, (m: string) => m.toUpperCase()).replace(/\s+,/g, ',');
const clip = (s: unknown, n: number) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1).trimEnd()}...` : t; };
const plural = (n: number, w: string, p = `${w}s`) => `${n} ${n === 1 ? w : p}`;

// ---------- unified shapes ----------
export interface Violation { code?: string | null; description: string; level?: string | null; status?: string | null; comments?: string | null }
export interface Inspection {
  date: string; type?: string | null; result: string; score?: number | null; grade?: string | null; standing: string;
  failed_or_closed: boolean; closed?: boolean; violations_cited?: number | null; critical_violations?: number | null; violations?: Violation[];
}
export interface Place {
  city: CityKey; city_name: string; id: string; name: string; also_known_as?: string | null; address: string; zip: string | null;
  borough?: string | null; cuisine?: string | null; facility_type?: string | null; risk?: string | null; license_status?: string | null;
  current_grade?: { grade: string; meaning: string; date: string | null; last_letter_grade?: string | null; last_letter_grade_date?: string | null } | null;
  latest_inspection: Inspection | null; match?: number; last_activity?: string | null;
}

// ---------- New York City ----------
export function nycStanding(score: number | null, closed: boolean): string {
  if (closed) return 'closed by the Health Department';
  if (score === null) return 'no score';
  if (score <= 13) return `${score} points, A range (0-13)`;
  if (score <= 27) return `${score} points, B range (14-27)`;
  return `${score} points, C range (28+)`;
}
const NYC_GRADE: Record<string, string> = { A: 'Grade A', B: 'Grade B', C: 'Grade C', Z: 'Grade pending', P: 'Grade pending (issued on re-opening)', N: 'Not yet graded' };

/** NYC violation rows of one or more establishments -> inspections (newest first) and the current posted grade. */
export function nycInspections(rows: any[]): { inspections: Inspection[]; grade: Place['current_grade'] } {
  const by = new Map<string, any[]>();
  for (const r of rows) {
    const d = ymd(r.inspection_date);
    if (!d || d.startsWith('1900')) continue;
    const k = `${d}|${r.inspection_type ?? ''}`;
    if (!by.has(k)) by.set(k, []);
    by.get(k)!.push(r);
  }
  const inspections: Inspection[] = [...by.values()].map((rs) => {
    const r0 = rs[0];
    const score = toNum(rs.find((r) => r.score !== undefined)?.score);
    const action = String(rs.find((r) => r.action)?.action ?? '');
    const closed = /closed by dohmh|re-closed/i.test(action);
    const grade = rs.find((r) => r.grade)?.grade ?? null;
    const viol = rs.filter((r) => r.violation_code).map((r) => ({ code: r.violation_code, description: clip(r.violation_description, 300), level: r.critical_flag ?? null }));
    const result = closed ? (/re-closed/i.test(action) ? 'Re-closed by DOHMH' : 'Closed by DOHMH') : /re-opened/i.test(action) ? 'Re-opened by DOHMH' : grade && 'ABC'.includes(grade) ? `Grade ${grade}` : score !== null ? `${score} points` : (action || 'Inspected');
    return {
      date: ymd(r0.inspection_date)!, type: r0.inspection_type ?? null, result, score, grade, standing: nycStanding(score, closed),
      failed_or_closed: closed || (score !== null && score >= 28), closed, violations_cited: viol.length,
      critical_violations: viol.filter((v) => v.level === 'Critical').length, violations: viol,
    };
  }).sort((a, b) => b.date.localeCompare(a.date) || String(b.type).localeCompare(String(a.type)));
  const graded = rows.filter((r) => r.grade && NYC_GRADE[r.grade]).sort((a, b) => String(b.grade_date ?? b.inspection_date).localeCompare(String(a.grade_date ?? a.inspection_date)));
  let grade: Place['current_grade'] = null;
  if (graded.length) {
    const g = graded[0];
    grade = { grade: g.grade, meaning: NYC_GRADE[g.grade], date: ymd(g.grade_date) ?? ymd(g.inspection_date) };
    if (!'ABC'.includes(g.grade)) {
      const letter = graded.find((r) => 'ABC'.includes(r.grade));
      grade.last_letter_grade = letter?.grade ?? null;
      grade.last_letter_grade_date = letter ? ymd(letter.grade_date) ?? ymd(letter.inspection_date) : null;
    }
  }
  return { inspections, grade };
}

const NYC_PLACE_COLS = 'camis,dba,boro,building,street,zipcode,cuisine_description';
function nycPlace(g: any): Place {
  return {
    city: 'nyc', city_name: 'New York City', id: String(g.camis), name: title(g.dba), address: `${g.building ?? ''} ${title(g.street)}`.trim(),
    zip: g.zipcode ?? null, borough: g.boro ?? null, cuisine: g.cuisine_description ?? null, latest_inspection: null, last_activity: ymd(g.last_date),
  };
}
async function nycRows(fetchText: FetchText, ids: string[]): Promise<any[]> {
  if (!ids.length) return [];
  return getJson(fetchText, socrata('nyc', {
    $select: 'camis,inspection_date,inspection_type,action,score,grade,grade_date,violation_code,violation_description,critical_flag',
    $where: `camis in(${ids.map(lit).join(',')})`, $order: 'inspection_date DESC', $limit: 5000,
  }), 'nyc');
}

// ---------- Chicago ----------
export function chicagoViolations(text: unknown): Violation[] {
  if (!text) return [];
  return String(text).split(' | ').map((v) => {
    const m = /^\s*(\d+)\.\s*(.*?)(?:\s+-\s+Comments:\s*([\s\S]*))?$/.exec(v);
    return m ? { code: m[1], description: title(m[2]).replace(/\bAnd\b/g, 'and'), comments: m[3] ? clip(m[3], 300) : null } : { code: null, description: clip(v, 300) };
  });
}
function chicagoInspection(r: any): Inspection {
  const res = String(r.results ?? 'Unknown');
  const viol = r.violations !== undefined ? chicagoViolations(r.violations) : undefined;
  return {
    date: ymd(r.inspection_date)!, type: r.inspection_type ?? null, result: res, standing: res,
    failed_or_closed: res === 'Fail', violations_cited: viol ? viol.length : null, ...(viol ? { violations: viol } : {}),
  };
}
function chicagoPlace(r: any): Place {
  return {
    city: 'chicago', city_name: 'Chicago', id: String(r.license_ ?? ''), name: title(r.dba_name),
    also_known_as: r.aka_name && norm(r.aka_name) !== norm(r.dba_name) ? title(r.aka_name) : null,
    address: title(r.address), zip: r.zip ? String(r.zip) : null, facility_type: r.facility_type ?? null, risk: r.risk ?? null,
    latest_inspection: chicagoInspection(r), last_activity: ymd(r.inspection_date),
  };
}

// ---------- Austin ----------
export function austinStanding(score: number | null): string {
  if (score === null) return 'no score';
  return score >= 90 ? `${score} of 100, green (90+)` : score >= 70 ? `${score} of 100, yellow (70-89)` : `${score} of 100, red (under 70, failing)`;
}
function austinInspection(r: any): Inspection {
  const score = toNum(r.score);
  return { date: ymd(r.inspection_date)!, type: r.process_description ?? null, result: score === null ? 'Inspected' : `${score} of 100`, score, standing: austinStanding(score), failed_or_closed: score !== null && score < 70 };
}
// Austin Public Health also inspects the rest of Travis County; the address ends with "<place>, TX <zip>".
const AUSTIN_PLACES = ['West Lake Hills', 'Dripping Springs', 'Sunset Valley', 'Mustang Ridge', 'Point Venture', 'Liberty Hill', 'Lago Vista', 'Round Rock',
  'Cedar Park', 'Del Valle', 'Bee Cave', 'The Hills', 'Pflugerville', 'Rollingwood', 'Webberville', 'Briarcliff', 'Jonestown', 'Georgetown', 'Spicewood',
  'Creedmoor', 'Manchaca', 'Driftwood', 'Wimberley', 'Lakeway', 'Leander', 'Volente', 'Garfield', 'Coupland', 'Austin', 'Manor', 'Elgin', 'Hutto', 'Buda', 'Kyle'];
/** "11023 Pecan Park Blvd Cedar Park, TX 78613-1527" -> street "11023 Pecan Park Blvd", locality "Cedar Park". */
export function austinAddress(a: unknown): { street: string; locality: string | null } {
  const s = String(a ?? '').replace(/\s+/g, ' ').trim();
  const m = /^(.*?),\s*TX\b/i.exec(s);
  if (!m) return { street: s, locality: null };
  const head = m[1].trim();
  for (const p of AUSTIN_PLACES) if (head.toUpperCase().endsWith(` ${p.toUpperCase()}`)) return { street: head.slice(0, head.length - p.length).trim(), locality: p };
  return { street: head, locality: null };
}
function austinPlace(r: any): Place {
  const { street, locality } = austinAddress(r.address);
  return {
    city: 'austin', city_name: 'Austin', id: String(r.facility_id ?? ''), name: String(r.restaurant_name ?? '').trim(), address: street,
    borough: locality && locality !== 'Austin' ? locality : null,
    zip: r.zip_code ? String(r.zip_code).slice(0, 5) : null, latest_inspection: austinInspection(r), last_activity: ymd(r.inspection_date),
  };
}

// ---------- Boston ----------
export const BOSTON_RESULTS: Record<string, [string, 'pass' | 'fail' | 'closed' | 'other']> = {
  HE_Pass: ['Pass', 'pass'], Pass: ['Pass', 'pass'], NoViol: ['Pass, no violations', 'pass'], PassViol: ['Pass with violations', 'pass'],
  HE_Fail: ['Fail', 'fail'], HE_FailExt: ['Fail, given time to correct', 'fail'], HE_FAILNOR: ['Fail', 'fail'], Fail: ['Fail', 'fail'], Failed: ['Fail', 'fail'],
  HE_VolClos: ['Voluntary closure', 'closed'], HE_Closure: ['Closure', 'closed'], Closed: ['Closed', 'closed'], HE_TSOP: ['Permit suspended (HE_TSOP)', 'closed'],
  HE_Hearing: ['Referred to a hearing', 'other'], HE_Filed: ['Filed (HE_Filed)', 'other'], HE_OutBus: ['Out of business', 'other'],
  HE_NotReq: ['Inspection not required', 'other'], HE_Misc: ['Other (HE_Misc)', 'other'], HE_Hold: ['On hold', 'other'], DATAERR: ['Data error', 'other'],
};
const NON_INSPECTION = new Set(['HE_NotReq', 'HE_Misc', 'HE_Hold', 'DATAERR']);
export const BOSTON_FAIL_CODES = Object.entries(BOSTON_RESULTS).filter(([, [, c]]) => c === 'fail' || c === 'closed').map(([k]) => k);
const BOS_LEVEL: Record<string, string> = { '*': '* core', '**': '** priority foundation', '***': '*** priority' };

function bostonInspection(code: string, date: string | null, counts?: { v?: unknown; vf?: unknown; p?: unknown }, violations?: Violation[]): Inspection {
  const [label, cls] = BOSTON_RESULTS[code] ?? [code || 'Unknown', 'other'];
  const vf = counts ? toNum(counts.vf) : violations ? violations.filter((v) => v.status === 'Fail').length : null;
  const p = counts ? toNum(counts.p) : violations ? violations.filter((v) => v.status === 'Fail' && v.level?.startsWith('***')).length : null;
  return {
    date: date ?? '', result: label, standing: `${label}${vf ? `, ${plural(vf, 'open violation')}${p ? ` (${p} priority ***)` : ''}` : ''}`,
    failed_or_closed: cls === 'fail' || cls === 'closed', closed: cls === 'closed', violations_cited: vf, critical_violations: p,
    ...(violations ? { violations } : {}),
  };
}
function bostonPlace(g: any): Place {
  return {
    city: 'boston', city_name: 'Boston', id: String(g.licenseno), name: title(g.businessname), also_known_as: g.dbaname ? title(g.dbaname) : null,
    address: title(String(g.address ?? '').replace(/\s+/g, ' ')), zip: g.zip ?? null, borough: g.city && norm(g.city) !== 'BOSTON' ? title(g.city) : null,
    facility_type: g.descript ?? null, license_status: g.licstatus ?? null, latest_inspection: null, last_activity: bostonDate(g.last),
  };
}
/** Grouped (licenseno, resultdttm, result, v, vf, p) rows -> latest real inspection per license. */
export function bostonLatest(rows: any[]): Map<string, Inspection> {
  const out = new Map<string, Inspection>();
  const fallback = new Map<string, Inspection>();
  for (const r of rows) {
    const k = String(r.licenseno);
    const ins = bostonInspection(r.result, bostonDate(r.resultdttm), r);
    if (!NON_INSPECTION.has(r.result)) { if (!out.has(k)) out.set(k, ins); } else if (!fallback.has(k)) fallback.set(k, ins);
  }
  for (const [k, v] of fallback) if (!out.has(k)) out.set(k, v);
  return out;
}

// ---------- search ----------
const MAX_GROUPS = 50;
async function searchCity(fetchText: FetchText, w: Where, name: string, zip: string | undefined, tokens: string[]): Promise<{ places: Place[]; capped: boolean }> {
  const like = (col: string) => tokens.map((t) => `upper(${col}) like ${lit(`%${t}%`)}`).join(' AND ');
  if (w.city === 'nyc') {
    const where = [`(${like('dba')})`, zip ? `zipcode=${lit(zip)}` : '', w.boro ? `boro=${lit(w.boro)}` : ''].filter(Boolean).join(' AND ');
    const groups = await getJson(fetchText, socrata('nyc', {
      $select: `${NYC_PLACE_COLS},max(inspection_date) as last_date`, $where: where, $group: NYC_PLACE_COLS, $order: 'last_date DESC', $limit: MAX_GROUPS,
    }), 'nyc');
    const seen = new Set<string>();
    const places = groups.filter((g: any) => !seen.has(g.camis) && seen.add(g.camis)).map(nycPlace);
    return { places, capped: groups.length >= MAX_GROUPS };
  }
  if (w.city === 'chicago') {
    const where = [`((${like('dba_name')}) OR (${like('aka_name')}))`, zip ? `zip=${Number(zip)}` : ''].filter(Boolean).join(' AND ');
    const rows = await getJson(fetchText, socrata('chicago', {
      $select: 'inspection_id,dba_name,aka_name,license_,facility_type,risk,address,zip,inspection_date,inspection_type,results', $where: where, $order: 'inspection_date DESC', $limit: 1000,
    }), 'chicago');
    const by = new Map<string, Place>();
    for (const r of rows) { const k = `${r.license_}|${norm(r.address)}`; if (!by.has(k)) by.set(k, chicagoPlace(r)); }
    return { places: [...by.values()], capped: rows.length >= 1000 };
  }
  if (w.city === 'austin') {
    const where = [`(${like('restaurant_name')})`, zip ? `starts_with(zip_code, ${lit(zip)})` : ''].filter(Boolean).join(' AND ');
    const rows = await getJson(fetchText, socrata('austin', {
      $select: 'restaurant_name,zip_code,inspection_date,score,address,facility_id,process_description', $where: where, $order: 'inspection_date DESC', $limit: 1000,
    }), 'austin');
    const by = new Map<string, Place>();
    for (const r of rows) { const k = String(r.facility_id); if (!by.has(k)) by.set(k, austinPlace(r)); }
    return { places: [...by.values()], capped: rows.length >= 1000 };
  }
  const blike = (col: string) => tokens.map((t) => `upper(${col}) LIKE ${lit(`%${t}%`)}`).join(' AND ');
  const groups = await getJson(fetchText, bostonSql(
    `SELECT licenseno, businessname, dbaname, address, city, zip, descript, licstatus, max(resultdttm) AS last FROM ${BT} ` +
    `WHERE ((${blike('businessname')}) OR (${blike('dbaname')})) AND resultdttm IS NOT NULL${zip ? ` AND zip = ${lit(zip)}` : ''} ` +
    `GROUP BY licenseno, businessname, dbaname, address, city, zip, descript, licstatus ORDER BY last DESC LIMIT ${MAX_GROUPS}`), 'boston');
  const seen = new Set<string>();
  const places = groups.filter((g: any) => !seen.has(g.licenseno) && seen.add(g.licenseno)).map(bostonPlace);
  return { places, capped: groups.length >= MAX_GROUPS };
}

/** Fill latest_inspection (and NYC grade) for the places that will be shown. At most one read per city. */
async function fillLatest(fetchText: FetchText, places: Place[]): Promise<void> {
  const nyc = places.filter((p) => p.city === 'nyc');
  if (nyc.length) {
    const rows = await nycRows(fetchText, nyc.map((p) => p.id));
    for (const p of nyc) {
      const { inspections, grade } = nycInspections(rows.filter((r: any) => String(r.camis) === p.id));
      if (inspections[0]) { const { violations: _v, ...li } = inspections[0]; p.latest_inspection = li; } else p.latest_inspection = null;
      p.current_grade = grade;
    }
  }
  const bos = places.filter((p) => p.city === 'boston');
  if (bos.length) {
    const rows = await getJson(fetchText, bostonSql(
      `SELECT licenseno, resultdttm, result, count(violation) AS v, sum(case when viol_status='Fail' then 1 else 0 end) AS vf, ` +
      `sum(case when viol_status='Fail' and viol_level='***' then 1 else 0 end) AS p FROM ${BT} WHERE licenseno IN (${bos.map((p) => lit(p.id)).join(',')}) ` +
      `AND resultdttm IS NOT NULL GROUP BY licenseno, resultdttm, result ORDER BY resultdttm DESC LIMIT 2000`), 'boston');
    const latest = bostonLatest(rows);
    for (const p of bos) p.latest_inspection = latest.get(p.id) ?? null;
  }
}

function placeLine(p: Place, i?: number): string {
  const li = p.latest_inspection;
  const where = [p.address, p.borough, p.zip].filter(Boolean).join(', ');
  const grade = p.current_grade ? ` ${p.current_grade.meaning}${p.current_grade.date ? ` (${p.current_grade.date})` : ''}${p.current_grade.last_letter_grade ? `, last letter grade ${p.current_grade.last_letter_grade} (${p.current_grade.last_letter_grade_date})` : ''}.` : '';
  const ins = li ? ` Latest inspection ${li.date}${li.type ? ` (${li.type})` : ''}: ${li.standing}${li.violations_cited ? `, ${plural(li.violations_cited, 'violation')}${li.critical_violations ? ` (${li.critical_violations} critical)` : ''}` : ''}.` : ' Not yet inspected.';
  const st = p.license_status && p.license_status !== 'Active' ? ` License ${p.license_status.toLowerCase()}.` : '';
  return `${i !== undefined ? `${i + 1}. ` : ''}${p.name} (${CITIES[p.city].name}, ${where}; id ${p.id})${grade}${ins}${st}`;
}

export async function searchRestaurants(fetchText: FetchText, a: { name: string; city?: string; zip?: unknown; address?: string; limit?: number }, now = new Date()) {
  const name = String(a.name ?? '').trim();
  if (name.length < 2) throw new InputError('Give a restaurant name (2 or more characters).');
  const zip = cleanZip(a.zip);
  const w = resolveWhere(a.city, zip);
  const tokens = nameTokens(name);
  const limit = Math.min(Math.max(a.limit ?? 10, 1), 25);
  const targets: Where[] = w ? [w] : CITY_KEYS.map((city) => ({ city }));
  const settled = await Promise.allSettled(targets.map((t) => searchCity(fetchText, t, name, zip, tokens)));
  const errors: string[] = [];
  let places: Place[] = [];
  let capped = false;
  settled.forEach((s, i) => {
    if (s.status === 'fulfilled') { places.push(...s.value.places); capped ||= s.value.capped; } else errors.push(`${CITIES[targets[i].city].name}: ${(s.reason as Error).message}`);
  });
  if (!places.length && errors.length === settled.length) throw new UpstreamError(errors.join(' '));
  if (a.address) {
    const at = nameTokens(a.address).map((t) => t.toUpperCase());
    places = places.filter((p) => at.every((t) => norm(p.address).includes(t)));
  }
  for (const p of places) p.match = matchScore(name, p.name, p.also_known_as);
  places.sort((x, y) => (y.match ?? 0) - (x.match ?? 0) || String(y.last_activity ?? '').localeCompare(String(x.last_activity ?? '')));
  const shown = places.slice(0, limit);
  await fillLatest(fetchText, shown);
  const scope = w ? `${CITIES[w.city].name}${w.boro ? ` (${w.boro})` : ''}${zip ? `, ZIP ${zip}` : ''}` : 'New York City, Chicago, Austin and Boston';
  const head = places.length
    ? `${plural(places.length, 'establishment')}${capped ? ' or more' : ''} matching "${name}" in ${scope}${a.address ? ` at "${a.address}"` : ''}${places.length > shown.length ? `, showing ${shown.length}` : ''}.`
    : `No establishment matching "${name}" in ${scope}${a.address ? ` at "${a.address}"` : ''}.`;
  const lines = [head, ...shown.map((p, i) => placeLine(p, i))];
  if (shown.length) lines.push('Use restaurant_inspection_history with the city and id for violations and past inspections.');
  if (errors.length) lines.push(`Not answered: ${errors.join(' ')}`);
  return {
    summary: lines.join('\n'), query: { name, city: w ? CITIES[w.city].name : null, borough: w?.boro ?? null, zip: zip ?? null, address: a.address ?? null },
    total_matches: places.length, results: shown, cities_searched: targets.map((t) => CITIES[t.city].name), errors,
    as_of: today(now), source: (w ? [SOURCE[w.city]] : CITY_KEYS.map((k) => SOURCE[k])).join('; '),
    notes: ['Each city grades differently: see restaurant_inspection_cities. A score or grade describes the day of the inspection only.'], more: more(),
  };
}

// ---------- history ----------
export async function inspectionHistory(fetchText: FetchText, a: { city?: string; zip?: unknown; id?: string | number; name?: string; address?: string; inspections?: number }, now = new Date()) {
  const zip = cleanZip(a.zip);
  const w = resolveWhere(a.city, zip);
  if (!w) throw new InputError('Give a city (New York City, Chicago, Austin or Boston) or a ZIP code.');
  const n = Math.min(Math.max(a.inspections ?? 8, 1), 25);
  let id = a.id !== undefined && a.id !== null && String(a.id).trim() !== '' ? String(a.id).trim() : '';
  let alternatives: Place[] = [];
  if (!id) {
    if (!a.name) throw new InputError('Give the establishment id from restaurant_inspection_search, or its name.');
    const s = await searchRestaurants(fetchText, { name: a.name, city: a.city ?? CITIES[w.city].name, zip, address: a.address, limit: 5 }, now);
    if (!s.results.length) throw new InputError(`No establishment matching "${a.name}" in ${CITIES[w.city].name}${zip ? ` ZIP ${zip}` : ''}.`);
    id = s.results[0].id;
    alternatives = s.results.slice(1);
  }
  if (!/^[A-Za-z0-9-]{1,20}$/.test(id)) throw new InputError(`Id "${id}" is not a valid establishment id.`);
  let place: Place;
  let inspections: Inspection[];
  if (w.city === 'nyc') {
    const rows = await getJson(fetchText, socrata('nyc', {
      $select: `${NYC_PLACE_COLS},inspection_date,inspection_type,action,score,grade,grade_date,violation_code,violation_description,critical_flag`,
      $where: `camis=${lit(id)}`, $order: 'inspection_date DESC', $limit: 2000,
    }), 'nyc');
    if (!rows.length) throw new InputError(`No New York City establishment with id (CAMIS) ${id}.`);
    const r0 = rows[0];
    place = nycPlace({ ...r0, last_date: r0.inspection_date });
    const h = nycInspections(rows);
    inspections = h.inspections;
    place.current_grade = h.grade;
  } else if (w.city === 'chicago') {
    if (!/^\d+$/.test(id) || id === '0') throw new InputError('A Chicago id is the license number (digits, not 0) from restaurant_inspection_search.');
    const rows = await getJson(fetchText, socrata('chicago', {
      $select: 'inspection_id,dba_name,aka_name,license_,facility_type,risk,address,zip,inspection_date,inspection_type,results,violations',
      $where: `license_=${id}`, $order: 'inspection_date DESC', $limit: 200,
    }), 'chicago');
    if (!rows.length) throw new InputError(`No Chicago establishment with license ${id}.`);
    place = chicagoPlace(rows[0]);
    inspections = rows.map(chicagoInspection);
  } else if (w.city === 'austin') {
    if (!/^\d+$/.test(id)) throw new InputError('An Austin id is the facility id (digits) from restaurant_inspection_search.');
    const rows = await getJson(fetchText, socrata('austin', {
      $select: 'restaurant_name,zip_code,inspection_date,score,address,facility_id,process_description', $where: `facility_id=${id}`, $order: 'inspection_date DESC', $limit: 200,
    }), 'austin');
    if (!rows.length) throw new InputError(`No Austin establishment with facility id ${id} in the last 3 years.`);
    place = austinPlace(rows[0]);
    inspections = rows.map(austinInspection);
  } else {
    const rows = await getJson(fetchText, bostonSql(
      `SELECT licenseno, businessname, dbaname, address, city, zip, descript, licstatus, resultdttm, result, violation, viol_level, violdesc, viol_status, comments ` +
      `FROM ${BT} WHERE licenseno = ${lit(id)} AND resultdttm IS NOT NULL ORDER BY resultdttm DESC LIMIT 1000`), 'boston');
    if (!rows.length) throw new InputError(`No Boston establishment with license ${id}.`);
    place = bostonPlace({ ...rows[0], last: rows[0].resultdttm });
    const by = new Map<string, any[]>();
    for (const r of rows) { const k = `${r.resultdttm}|${r.result}`; if (!by.has(k)) by.set(k, []); by.get(k)!.push(r); }
    const groups = [...by.values()];
    const real = groups.filter((rs) => !NON_INSPECTION.has(rs[0].result));
    inspections = (real.length ? real : groups).map((rs) => bostonInspection(rs[0].result, bostonDate(rs[0].resultdttm), undefined,
      rs.filter((r) => r.violation || r.violdesc).map((r) => ({
        code: r.violation ?? null, description: clip(r.violdesc, 300), level: r.viol_level ? BOS_LEVEL[r.viol_level] ?? r.viol_level : null,
        status: r.viol_status ?? null, comments: r.comments ? clip(r.comments, 300) : null,
      }))));
  }
  inspections.sort((x, y) => y.date.localeCompare(x.date));
  place.latest_inspection = inspections[0] ?? null;
  const shown = inspections.slice(0, n).map((x, i) => (i === 0 ? x : { ...x, violations: x.violations?.filter((v) => w.city !== 'boston' || v.status === 'Fail') }));
  const since3y = addDays(today(now), -3 * 365);
  const recent = inspections.filter((x) => x.date >= since3y);
  const failed = recent.filter((x) => x.failed_or_closed);
  const closures = recent.filter((x) => x.closed);
  const li = place.latest_inspection;
  const lines = [placeLine(place)];
  if (li?.violations?.length) {
    const vs = w.city === 'boston' ? li.violations.filter((v) => v.status === 'Fail') : li.violations;
    const all = w.city === 'boston' ? li.violations : [];
    if (vs.length) lines.push(`Violations at the latest inspection: ${vs.slice(0, 8).map((v) => `${v.level ? `[${v.level}] ` : ''}${clip(v.description, 120)}`).join('; ')}${vs.length > 8 ? `; and ${vs.length - 8} more` : ''}.`);
    else if (all.length) lines.push(`${plural(all.length, 'earlier violation')} marked corrected at the latest inspection.`);
  } else if (w.city === 'austin') lines.push('Austin publishes scores only, without the violation list.');
  lines.push(`Last 3 years: ${plural(recent.length, 'inspection')}, ${failed.length} ${w.city === 'nyc' ? 'closures or C-range scores' : w.city === 'austin' ? 'under 70' : 'failed or closed'}${closures.length && w.city !== 'chicago' ? ` (${plural(closures.length, 'closure')})` : ''}.`);
  lines.push(`Recent inspections: ${inspections.slice(0, Math.min(n, 6)).map((x) => `${x.date} ${x.standing === 'no score' && x.type ? `${x.type}, no score` : x.standing}`).join(' | ')}`);
  if (alternatives.length) lines.push(`Other matches: ${alternatives.map((p) => `${p.name}, ${p.address} (id ${p.id})`).join('; ')}.`);
  return {
    summary: lines.join('\n'), establishment: place, inspections: shown, inspections_total: inspections.length,
    last_3_years: { inspections: recent.length, failed_or_closed: failed.length, closures: closures.length },
    other_matches: alternatives.map((p) => ({ id: p.id, name: p.name, address: p.address })),
    grading: CITIES[w.city].scale, as_of: today(now), source: SOURCE[w.city], more: more(),
  };
}

// ---------- recent failures ----------
async function newestDate(fetchText: FetchText, city: CityKey): Promise<string> {
  const rows = city === 'boston'
    ? await getJson(fetchText, bostonSql(`SELECT max(resultdttm) AS d FROM ${BT}`), 'boston')
    : await getJson(fetchText, socrata(city, { $select: 'max(inspection_date) as d' }), city);
  const d = city === 'boston' ? bostonDate(rows[0]?.d) : ymd(rows[0]?.d);
  if (!d) throw new UpstreamError(`${CITIES[city].name} open data returned no inspection dates.`);
  return d;
}

export async function recentFailures(fetchText: FetchText, a: { city?: string; zip?: unknown; days?: number; limit?: number }, now = new Date()) {
  const zip = cleanZip(a.zip);
  const w = resolveWhere(a.city, zip);
  if (!w) throw new InputError('Give a city (New York City, a borough, Chicago, Austin or Boston) or a ZIP code.');
  const days = Math.min(Math.max(a.days ?? 30, 1), 365);
  const limit = Math.min(Math.max(a.limit ?? 15, 1), 50);
  const newest = await newestDate(fetchText, w.city);
  const since = addDays(newest, -(days - 1));
  const CAP = 1000;
  let items: Place[] = [];
  let rowsRead = 0;
  if (w.city === 'nyc') {
    const cols = `${NYC_PLACE_COLS},inspection_date,inspection_type,action,score,grade`;
    const where = [`inspection_date >= ${lit(since)}`, `(upper(action) like '%CLOSED%' OR score >= 28)`, zip ? `zipcode=${lit(zip)}` : '', w.boro ? `boro=${lit(w.boro)}` : ''].filter(Boolean).join(' AND ');
    const rows = await getJson(fetchText, socrata('nyc', { $select: `${cols},count(violation_code) as n`, $where: where, $group: cols, $order: 'inspection_date DESC', $limit: CAP }), 'nyc');
    rowsRead = rows.length;
    items = rows.map((r: any) => {
      const p = nycPlace(r);
      const { violations: _v, critical_violations: _c, ...x } = nycInspections([r]).inspections[0];
      p.latest_inspection = { ...x, violations_cited: toNum(r.n) };
      return p;
    });
  } else if (w.city === 'chicago') {
    const where = [`inspection_date >= ${lit(since)}`, `results='Fail'`, zip ? `zip=${Number(zip)}` : ''].filter(Boolean).join(' AND ');
    const rows = await getJson(fetchText, socrata('chicago', {
      $select: 'inspection_id,dba_name,aka_name,license_,facility_type,risk,address,zip,inspection_date,inspection_type,results', $where: where, $order: 'inspection_date DESC', $limit: CAP,
    }), 'chicago');
    rowsRead = rows.length;
    items = rows.map(chicagoPlace);
  } else if (w.city === 'austin') {
    const where = [`inspection_date >= ${lit(since)}`, 'score < 70', zip ? `starts_with(zip_code, ${lit(zip)})` : ''].filter(Boolean).join(' AND ');
    const rows = await getJson(fetchText, socrata('austin', {
      $select: 'restaurant_name,zip_code,inspection_date,score,address,facility_id,process_description', $where: where, $order: 'inspection_date DESC', $limit: CAP,
    }), 'austin');
    rowsRead = rows.length;
    items = rows.map(austinPlace);
  } else {
    const rows = await getJson(fetchText, bostonSql(
      `SELECT licenseno, businessname, dbaname, address, city, zip, descript, licstatus, resultdttm, result, count(violation) AS v, ` +
      `sum(case when viol_status='Fail' then 1 else 0 end) AS vf, sum(case when viol_status='Fail' and viol_level='***' then 1 else 0 end) AS p FROM ${BT} ` +
      `WHERE resultdttm >= ${lit(since)} AND result IN (${BOSTON_FAIL_CODES.map(lit).join(',')})${zip ? ` AND zip = ${lit(zip)}` : ''} ` +
      `GROUP BY licenseno, businessname, dbaname, address, city, zip, descript, licstatus, resultdttm, result ORDER BY resultdttm DESC LIMIT ${CAP}`), 'boston');
    rowsRead = rows.length;
    items = rows.map((r: any) => { const p = bostonPlace({ ...r, last: r.resultdttm }); p.latest_inspection = bostonInspection(r.result, bostonDate(r.resultdttm), r); return p; });
  }
  const closures = items.filter((p) => p.latest_inspection?.closed).length;
  const scope = `${CITIES[w.city].name}${w.boro ? ` (${w.boro})` : ''}${zip ? `, ZIP ${zip}` : ''}`;
  const what = w.city === 'nyc' ? 'Health Department closures or scores of 28+ (C range)' : w.city === 'chicago' ? 'failed inspections' : w.city === 'austin' ? 'inspection scores under 70' : 'failed inspections or closures';
  const count = `${rowsRead >= CAP ? 'At least ' : ''}${items.length}`;
  const lines = [
    `${scope}: ${count} ${what} from ${since} to ${newest} (${days} days to the newest published inspection)${w.city === 'nyc' || w.city === 'boston' ? `, ${plural(closures, 'closure')}` : ''}.`,
    ...items.slice(0, limit).map((p, i) => `${i + 1}. ${p.latest_inspection?.date} ${p.name}, ${p.address}${p.zip ? ` ${p.zip}` : ''} (id ${p.id}): ${p.latest_inspection?.standing}${p.latest_inspection?.type ? `, ${p.latest_inspection.type}` : ''}`),
  ];
  if (!items.length) lines.push('A failure is often followed within days by a passing re-inspection; use restaurant_inspection_history for one place.');
  else lines.push('Many of these passed a re-inspection days later: check restaurant_inspection_history before drawing conclusions.');
  return {
    summary: lines.join('\n'), city: CITIES[w.city].name, borough: w.boro ?? null, zip: zip ?? null, from: since, to: newest, days, criterion: what,
    count: items.length, count_is_capped: rowsRead >= CAP, closures, results: items.slice(0, limit), newest_published_inspection: newest,
    as_of: newest, source: SOURCE[w.city], more: more(),
  };
}

// ---------- coverage ----------
export async function cityCoverage(fetchText: FetchText, _a: Record<string, never> = {}, now = new Date()) {
  const dates = await Promise.allSettled(CITY_KEYS.map((k) => newestDate(fetchText, k)));
  const cities = CITY_KEYS.map((k, i) => {
    const d = dates[i];
    const newest = d.status === 'fulfilled' ? d.value : null;
    const lag = newest ? Math.round((Date.parse(`${today(now)}T00:00:00Z`) - Date.parse(`${newest}T00:00:00Z`)) / 86400000) : null;
    return { ...CITIES[k], newest_published_inspection: newest, days_behind: lag, error: d.status === 'rejected' ? (d.reason as Error).message : null, source: SOURCE[k] };
  });
  const lines = [
    'Restaurant health inspections are covered for 4 cities, read live from each city\'s open data portal:',
    ...cities.map((c) => `${c.name}, ${c.state} (${c.agency}): newest published inspection ${c.newest_published_inspection ?? 'unknown'}${c.days_behind !== null ? ` (${c.days_behind} days ago)` : ''}. ${c.scale} ${c.detail}`),
    'Not covered: other cities and counties publish their own results; checked and left out because their open data stopped updating: Montgomery County MD (2024), Dallas (2024), San Francisco (2019).',
  ];
  return { summary: lines.join('\n'), cities, as_of: today(now), source: CITY_KEYS.map((k) => SOURCE[k]).join('; '), more: more() };
}
