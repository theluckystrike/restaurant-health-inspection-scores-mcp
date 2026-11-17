// Fixtures in test/fixtures/ were downloaded live on 2026-11-17 by ~/mcp-servers-work/s1117w4/rest/fixtures.py with the same
// queries the server sends (NYC DOHMH 43nn-pn8j, Chicago 4ijn-s7e5, Austin ecmv-9xxi, Boston CKAN datastore_search_sql).
// manifest.json maps each file to its host and to substrings of the request's query values; the fake fetch below serves
// the matching file and fails on anything else. Expected values were computed separately in Python (expect.py) from the files:
// newest inspections NYC 2026-11-14, Chicago 2026-11-13, Austin 2026-10-23, Boston 2026-11-13 (local date of 20:37 UTC).
// Katz's Delicatessen (NYC): 2 establishments. CAMIS 40732665: latest inspection 2026-09-30 (Inter-Agency Task Force), 0 points,
// posted grade A of 2025-02-25; 8 inspections, 7 in the last 3 years, 0 closures or C-range scores; 2026-07-13 cycle inspection 20 points
// with 7 violations. CAMIS 50062888 (Brooklyn): 2025-06-11, 7 points, 2 violations, grade A.
// Au Cheval (Chicago): licenses 2120653 (latest 2025-06-17 Pass, Canvass; 21 inspections, 3 in 3 years, 0 Fail) and 2120654.
// Franklin Barbecue (Austin) facility 10523909: 91 (2025-05-21), 86, 92.
// Neptune (Boston): 4 licenses, 23410 first; latest real inspection 2026-07-23 HE_Pass (2026-09-23 HE_NotReq is not an inspection),
// 66 inspections, 13 in 3 years, 5 failed or closed, 1 closure; the 2026-07-23 inspection lists 3 violations, all corrected.
// Failures: NYC 10002 from 2026-10-16: 9 (first Hwa Yuan Szechuan 2026-11-09, 37 points, 7 violations), 0 closures;
// Chicago 60632 from 2026-10-15: 19 (first Tony's Michoacana 2026-11-13); Austin 60 days from 2026-08-25: 7 under 70
// (first Tian Tian Golden Palace Seafood and Dim Sum 2026-10-22, 67); Boston 02108 from 2026-10-15: 26 (first Kala Thai Cookery
// 2026-11-12 HE_Fail, 4 open violations), 0 closures.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import {
  resolveCity, cityForZip, cleanZip, nameTokens, austinAddress, lit, matchScore, bostonDate, chicagoViolations, nycStanding, austinStanding,
  searchRestaurants, inspectionHistory, recentFailures, cityCoverage, InputError, UpstreamError, UTM,
} from '../dist/core.js';

const fx = (n) => readFileSync(new URL(`./fixtures/${n}`, import.meta.url), 'utf8');
const MANIFEST = JSON.parse(fx('manifest.json'));
const describe = (u) => { const x = new URL(u); return { host: x.hostname, text: [...x.searchParams.values()].join(' ') }; };
const seen = [];
const f = async (u) => {
  seen.push(u);
  const { host, text } = describe(u);
  const hit = MANIFEST.find((m) => m.host === host && m.match.every((s) => text.includes(s)));
  if (!hit) throw new Error(`HTTP 404 (no fixture for ${host} ${text.slice(0, 200)})`);
  return fx(hit.file);
};
const NOW = new Date('2026-11-17T12:00:00Z');

test('places, ZIPs, tokens and literals', () => {
  assert.deepEqual(resolveCity('Brooklyn'), { city: 'nyc', boro: 'Brooklyn' });
  assert.deepEqual(resolveCity('New York, NY'), { city: 'nyc' });
  assert.deepEqual(resolveCity('Chicago, IL'), { city: 'chicago' });
  assert.deepEqual(resolveCity('Dorchester'), { city: 'boston' });
  assert.deepEqual(resolveCity('austin tx'), { city: 'austin' });
  assert.throws(() => resolveCity('Seattle'), InputError);
  assert.equal(cityForZip('10002'), 'nyc'); assert.equal(cityForZip('11372'), 'nyc'); assert.equal(cityForZip('60632'), 'chicago');
  assert.equal(cityForZip('78702'), 'austin'); assert.equal(cityForZip('02108'), 'boston');
  assert.throws(() => cityForZip('94110'), InputError);
  assert.equal(cleanZip(2108), '02108'); assert.equal(cleanZip('78702-4222'), '78702'); assert.equal(cleanZip(undefined), undefined);
  assert.throws(() => cleanZip('1234x'), InputError);
  assert.deepEqual(nameTokens("Katz's Delicatessen"), ['DELICATESSEN', 'KATZ']);
  assert.deepEqual(nameTokens('The Restaurant'), ['RESTAURANT', 'THE']);
  assert.throws(() => nameTokens('a'), InputError);
  assert.equal(lit("O'Neil"), "'O''Neil'");
  assert.equal(matchScore("Katz's Delicatessen", "KATZ'S DELICATESSEN"), 3);
  assert.equal(matchScore('Neptune', 'Bennington Liquor Store Inc.', 'Neptune Liquors'), 2);
  assert.equal(bostonDate('2026-11-13 20:37:00+00'), '2026-11-13');
  assert.equal(bostonDate('2026-02-14 03:11:09+00'), '2026-02-13');
  assert.equal(nycStanding(12, false), '12 points, A range (0-13)'); assert.match(nycStanding(37, false), /C range/); assert.match(nycStanding(5, true), /closed/);
  assert.match(austinStanding(67), /red/); assert.match(austinStanding(91), /green/);
  const v = chicagoViolations('57. ALL FOOD EMPLOYEES HAVE FOOD HANDLER TRAINING - Comments: Violation Codes: 2-102.13 | 58. ALLERGEN TRAINING AS REQUIRED');
  assert.equal(v.length, 2); assert.equal(v[0].code, '57'); assert.match(v[0].comments, /2-102\.13/); assert.equal(v[1].comments, null);
  assert.match(UTM, /utm_medium=restaurant-health-inspection-scores-mcp/);
  assert.deepEqual(austinAddress('9041  RESEARCH NB BLVD Unit 100 AUSTIN, TX 78758'), { street: '9041 RESEARCH NB BLVD Unit 100', locality: 'Austin' });
  assert.deepEqual(austinAddress('100 Main St West Lake Hills, TX 78746'), { street: '100 Main St', locality: 'West Lake Hills' });
  assert.deepEqual(austinAddress('no comma here'), { street: 'no comma here', locality: null });
});

test('user input cannot break out of the SoQL or SQL string literals', async () => {
  const urls = [];
  const rec = async (u) => { urls.push(u); return u.includes('boston.gov') ? '{"success":true,"result":{"records":[]}}' : '[]'; };
  const r = await searchRestaurants(rec, { name: "x' OR 1=1 -- Joe's%_Pizza" }, NOW);
  assert.equal(r.total_matches, 0);
  assert.equal(urls.length, 4);
  for (const u of urls) {
    const { text } = describe(u);
    for (const m of text.matchAll(/like '([^']*)'/gi)) assert.match(m[1], /^%[A-Z0-9]+%$/, m[1]);
    assert.ok(!/1=1|--/.test(text), text);
  }
});

test('search in NYC: Katz\'s Delicatessen, posted grade and latest inspection', async () => {
  const r = await searchRestaurants(f, { name: "Katz's Delicatessen", city: 'New York' }, NOW);
  assert.equal(r.total_matches, 2);
  const [m, b] = r.results;
  assert.equal(m.id, '40732665'); assert.equal(m.borough, 'Manhattan'); assert.equal(m.address, '205 East Houston Street'); assert.equal(m.name, "Katz's Delicatessen");
  assert.equal(m.current_grade.grade, 'A'); assert.equal(m.current_grade.date, '2025-02-25');
  assert.equal(m.latest_inspection.date, '2026-09-30'); assert.equal(m.latest_inspection.score, 0); assert.equal(m.latest_inspection.violations, undefined);
  assert.equal(b.id, '50062888'); assert.equal(b.latest_inspection.date, '2025-06-11'); assert.equal(b.latest_inspection.score, 7); assert.equal(b.latest_inspection.violations_cited, 2);
  assert.match(r.summary, /2 establishments matching "Katz's Delicatessen" in New York City/);
  assert.match(r.summary, /Grade A \(2025-02-25\)/);
  assert.match(r.more, /utm_medium=restaurant-health-inspection-scores-mcp/);
});

test('search without a city covers all four cities', async () => {
  const r = await searchRestaurants(f, { name: "Katz's Delicatessen" }, NOW);
  assert.deepEqual(r.cities_searched, ['New York City', 'Chicago', 'Austin', 'Boston']);
  assert.equal(r.results.length, 2); assert.deepEqual(r.errors, []);
});

test('search in Chicago, Austin and Boston', async () => {
  const c = await searchRestaurants(f, { name: 'Au Cheval', city: 'Chicago' }, NOW);
  assert.equal(c.total_matches, 2, 'two addresses with a trailing space collapse into one establishment');
  assert.equal(c.results[0].id, '2120653'); assert.equal(c.results[0].latest_inspection.date, '2025-06-17');
  assert.equal(c.results[0].latest_inspection.result, 'Pass'); assert.equal(c.results[0].latest_inspection.type, 'Canvass');
  const a = await searchRestaurants(f, { name: 'Franklin Barbecue', zip: '78702' }, NOW);
  assert.equal(a.results[0].id, '10523909'); assert.equal(a.results[0].address, '1001 E 3rd St'); assert.equal(a.results[0].zip, '78702');
  assert.equal(a.results[0].latest_inspection.score, 91); assert.match(a.results[0].latest_inspection.standing, /green/);
  const b = await searchRestaurants(f, { name: 'Neptune', city: 'Boston' }, NOW);
  assert.equal(b.total_matches, 4);
  assert.equal(b.results[0].id, '23410'); assert.equal(b.results[0].latest_inspection.date, '2026-07-23'); assert.equal(b.results[0].latest_inspection.result, 'Pass');
  const benn = b.results.find((p) => p.id === '17612');
  assert.equal(benn.also_known_as, 'Neptune Liquors'); assert.equal(benn.latest_inspection.date, '2008-05-30');
  const flt = await searchRestaurants(f, { name: 'Neptune', city: 'Boston', address: 'Salem' }, NOW);
  assert.deepEqual(flt.results.map((p) => p.id), ['23410']);
});

test('history: NYC, Chicago, Austin and Boston', async () => {
  const n = await inspectionHistory(f, { city: 'NYC', id: '40732665' }, NOW);
  assert.equal(n.inspections_total, 8);
  assert.deepEqual(n.last_3_years, { inspections: 7, failed_or_closed: 0, closures: 0 });
  assert.match(n.summary, /2026-07-13 Administrative Miscellaneous \/ Initial Inspection, no score/);
  assert.equal(n.inspections[1].date, '2026-07-13'); assert.equal(n.inspections[1].score, 20); assert.equal(n.inspections[1].violations.length, 7);
  assert.match(n.inspections[1].standing, /B range/);
  assert.equal(n.establishment.current_grade.grade, 'A');
  const c = await inspectionHistory(f, { city: 'Chicago', id: 2120653 }, NOW);
  assert.equal(c.inspections_total, 21); assert.deepEqual(c.last_3_years, { inspections: 3, failed_or_closed: 0, closures: 0 });
  assert.equal(c.inspections[0].result, 'Pass');
  const a = await inspectionHistory(f, { city: 'Austin', id: '10523909' }, NOW);
  assert.deepEqual(a.inspections.map((x) => x.score), [91, 86, 92]);
  assert.match(a.summary, /scores only/);
  const b = await inspectionHistory(f, { city: 'Boston', id: '23410' }, NOW);
  assert.equal(b.inspections_total, 66);
  assert.deepEqual(b.last_3_years, { inspections: 13, failed_or_closed: 5, closures: 1 });
  assert.equal(b.inspections[0].date, '2026-07-23'); assert.equal(b.inspections[0].result, 'Pass');
  assert.equal(b.inspections[0].violations.length, 3); assert.ok(b.inspections[0].violations.every((v) => v.status === 'Pass'));
  assert.match(b.summary, /3 earlier violations marked corrected/);
  const byName = await inspectionHistory(f, { city: 'Boston', name: 'Neptune' }, NOW);
  assert.equal(byName.establishment.id, '23410'); assert.equal(byName.other_matches.length, 3);
});

test('recent failures and closures by city and ZIP', async () => {
  const n = await recentFailures(f, { zip: '10002' }, NOW);
  assert.equal(n.city, 'New York City'); assert.equal(n.from, '2026-10-16'); assert.equal(n.to, '2026-11-14');
  assert.equal(n.count, 9); assert.equal(n.closures, 0);
  assert.equal(n.results[0].name, 'Hwa Yuan Szechuan'); assert.equal(n.results[0].latest_inspection.score, 37);
  assert.match(n.results[0].latest_inspection.standing, /C range/); assert.equal(n.results[0].latest_inspection.violations_cited, 7);
  const c = await recentFailures(f, { city: 'Chicago', zip: 60632 }, NOW);
  assert.equal(c.count, 19); assert.equal(c.from, '2026-10-15'); assert.equal(c.results[0].name, "Tony's Michoacana");
  assert.equal(c.results[1].name, 'Taqueria Mi Pueblo III Inc.'); assert.equal(c.results[2].name, 'La Ciudad De Piedradura, Inc.');
  const a = await recentFailures(f, { city: 'Austin', days: 60 }, NOW);
  assert.equal(a.count, 7); assert.equal(a.from, '2026-08-25'); assert.equal(a.to, '2026-10-23');
  assert.equal(a.results[0].latest_inspection.score, 67); assert.match(a.results[0].latest_inspection.standing, /red/);
  assert.deepEqual(a.results.slice(0, 3).map((p) => [p.address, p.borough, p.zip]),
    [['10901 N Lamar Blvd Ste A1', null, '78753'], ['11023 Pecan Park Blvd', 'Cedar Park', '78613'], ['21814 W SH 71', 'Spicewood', '78669']]);
  const b = await recentFailures(f, { zip: '02108' }, NOW);
  assert.equal(b.count, 26); assert.equal(b.closures, 0); assert.equal(b.from, '2026-10-15');
  assert.equal(b.results[0].name, 'Kala Thai Cookery'); assert.equal(b.results[0].latest_inspection.date, '2026-11-12');
  assert.equal(b.results[0].latest_inspection.violations_cited, 4);
  const lim = await recentFailures(f, { zip: '02108', limit: 3 }, NOW);
  assert.equal(lim.results.length, 3); assert.equal(lim.count, 26);
});

test('coverage: four cities with the newest published inspection', async () => {
  const r = await cityCoverage(f, {}, NOW);
  assert.deepEqual(r.cities.map((c) => [c.key, c.newest_published_inspection, c.days_behind]),
    [['nyc', '2026-11-14', 3], ['chicago', '2026-11-13', 4], ['austin', '2026-10-23', 25], ['boston', '2026-11-13', 4]]);
});

test('input errors and upstream errors', async () => {
  await assert.rejects(searchRestaurants(f, { name: 'Pizza', city: 'Seattle' }, NOW), InputError);
  await assert.rejects(searchRestaurants(f, { name: 'Pizza', city: 'Chicago', zip: '10002' }, NOW), /ZIP 10002 is in New York City/);
  await assert.rejects(inspectionHistory(f, { id: '1' }, NOW), InputError);
  await assert.rejects(inspectionHistory(f, { city: 'Chicago', id: 'abc' }, NOW), InputError);
  await assert.rejects(recentFailures(f, {}, NOW), InputError);
  await assert.rejects(searchRestaurants(async () => 'not json', { name: 'Pizza', city: 'NYC' }, NOW), UpstreamError);
  await assert.rejects(searchRestaurants(async () => '{"success":false,"error":{"message":"x"}}', { name: 'Pizza', city: 'Boston' }, NOW), UpstreamError);
  await assert.rejects(recentFailures(async () => { throw new Error('HTTP 503'); }, { city: 'Austin' }, NOW), /did not answer \(HTTP 503\)/);
  const partial = await searchRestaurants(async (u) => { if (u.includes('boston')) throw new Error('HTTP 503'); return '[]'; }, { name: 'Pizza' }, NOW);
  assert.equal(partial.errors.length, 1); assert.match(partial.summary, /Not answered: Boston/);
});

test('stdio: initialize, tools/list with annotations and a tools/call error over JSON-RPC (offline)', async () => {
  const child = spawn(process.execPath, [new URL('../dist/stdio.js', import.meta.url).pathname], { stdio: ['pipe', 'pipe', 'ignore'] });
  const lines = []; let buf = '';
  const got = (id) => new Promise((res) => { const iv = setInterval(() => { const m = lines.find((l) => l.id === id); if (m) { clearInterval(iv); res(m); } }, 10); });
  child.stdout.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { lines.push(JSON.parse(buf.slice(0, i))); buf = buf.slice(i + 1); } });
  const send = (m) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n');
  send({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } });
  assert.equal((await got(1)).result.serverInfo.name, 'restaurant-health-inspection-scores-mcp');
  send({ method: 'notifications/initialized' });
  send({ id: 2, method: 'tools/list' });
  const tools = (await got(2)).result.tools;
  assert.deepEqual(tools.map((t) => t.name), ['restaurant_inspection_search', 'restaurant_inspection_history', 'restaurant_inspection_failures', 'restaurant_inspection_cities']);
  for (const t of tools) { assert.ok(t.title); assert.equal(t.annotations.readOnlyHint, true); assert.equal(t.annotations.destructiveHint, false); assert.equal(t.annotations.openWorldHint, true); }
  send({ id: 3, method: 'tools/call', params: { name: 'restaurant_inspection_failures', arguments: { city: 'Narnia' } } });
  const r3 = await got(3);
  child.kill();
  assert.equal(r3.result?.isError ?? Boolean(r3.error), true);
});
