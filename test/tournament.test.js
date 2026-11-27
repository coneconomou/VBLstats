// Tournament-only logic, on the finished U16 Women Nationals 2026 (two pools of 6, then finals).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseSchedule, parseStandings, fixturesFromSchedule } from '../src/genius.js';
import {
  TOURNAMENTS, tournamentDays, defaultDay, poolTables, poolOf, commonOpponents, tournamentNotes, dayLabel, longDayLabel, completePools,
} from '../src/tournament.js';

const page = (n) => readFileSync(new URL(`./fixtures/genius/${n}.html`, import.meta.url), 'utf8');
const schedule = parseSchedule(page('schedule-49109'));
const groupIds = new Set(parseSchedule(page('schedule-49109-group')).map((g) => g.id));
const fixtures = fixturesFromSchedule(schedule, { id: '49109', name: 'U16 Women', timeZone: 'Australia/Melbourne' }, groupIds);
const p1 = parseStandings(page('standings-49109-pool1'));
const pools = [
  { label: 'Group A', rows: parseStandings(page('standings-49109-pool2')).rows },
  { label: 'Group B', rows: p1.rows },
];
const VIC = '199502'; // Victoria Country, Group B
const NSM = '199508'; // New South Wales Metro, Group B

test('tournament list: every entry has what the loader needs', () => {
  for (const t of TOURNAMENTS) {
    assert.ok(t.id && t.name && t.account && t.timeZone && t.divisions.length, t.name);
    assert.ok(t.divisions.every((d) => /^\d+$/.test(d.id) && d.name));
  }
});

test('day labels', () => {
  assert.equal(dayLabel('2026-11-30'), 'Mon 30');
  assert.equal(longDayLabel('2026-12-01'), 'Tue 1 Dec');
});

test('days: pool days, then finals days', () => {
  const days = tournamentDays(schedule, (id) => !groupIds.has(id));
  assert.equal(days[0].day, '2026-07-04');
  assert.equal(days[0].sub, 'Pool games');
  assert.equal(days.at(-1).sub, 'Finals');
  assert.deepEqual(days.map((d) => d.day), [...days.map((d) => d.day)].sort());
  assert.equal(days.reduce((n, d) => n + schedule.filter((g) => g.start.startsWith(d.day)).length, 0), 46);
});

test('default day: latest day with a game started, else the first day', () => {
  const upcoming = [
    { start: '2026-11-30T08:30:00', startUtc: '2026-11-29T22:30:00', status: 'SCHEDULED' },
    { start: '2026-12-01T12:30:00', startUtc: '2026-12-01T02:30:00', status: 'SCHEDULED' },
  ];
  assert.equal(defaultDay(upcoming, '2026-11-28T00:00:00'), '2026-11-30');
  assert.equal(defaultDay(upcoming, '2026-12-01T03:00:00'), '2026-12-01');
  assert.equal(defaultDay([{ ...upcoming[1], status: 'IN_PROGRESS' }, upcoming[0]], '2026-11-01T00:00:00'), '2026-12-01');
});

test('pool tables: official rows plus form over the whole tournament', () => {
  const tables = poolTables(pools, fixtures);
  assert.deepEqual(tables.map((t) => t.label), ['Group A', 'Group B']);
  const vic = tables[1].rows.find((r) => r.teamId === VIC);
  assert.equal(vic.played, 5);
  assert.equal(vic.form.length, fixtures.data.filter((f) => f.competitors.some((c) => c.entityId === VIC)).length, 'pool games and finals');
  assert.equal(vic.form.slice(0, 5), 'WWWWW', 'unbeaten in the pool (5-0)');
  assert.equal(vic.next, null, 'tournament over');
  assert.deepEqual(poolOf(pools, VIC), { label: 'Group B', position: 1, wins: 5, losses: 0 });
  assert.equal(poolOf(pools, 'nope'), null);
});

test('common opponents: everyone both teams played, not each other', () => {
  const common = commonOpponents(fixtures.data, fixtures.includes, VIC, NSM);
  assert.ok(common.length >= 4, 'same pool: at least the other 4 pool teams');
  assert.ok(common.every((c) => c.opponent.id !== VIC && c.opponent.id !== NSM));
  assert.ok(common.every((c) => c.a.length && c.b.length));
  assert.equal(new Set(common.map((c) => c.opponent.id)).size, common.length, 'each opponent once');
});

test('tournament notes: sample size, pool stakes, common opponents, fouls drawn', () => {
  const a = { id: 'A', name: 'Rowville Secondary College', short: 'RSC' };
  const b = { id: 'B', name: 'The Southport School', short: 'TSS' };
  const next = { type: 'REGULAR' };
  const pool = (wins, losses, position) => ({ label: 'Pool A', position, wins, losses });
  const common = [{ opponent: { id: 'C', name: 'Berwick College' }, a: [{ won: true, scoreFor: 70, scoreAgainst: 58 }], b: [{ won: false, scoreFor: 60, scoreAgainst: 63 }] }];
  const players = [
    { teamId: 'A', name: 'J. Smith', gp: 2, fdpg: 5.5, foulspg: 1 },
    { teamId: 'B', name: 'K. Lee', gp: 2, fdpg: 2, foulspg: 4 },
  ];
  const notes = tournamentNotes({ a, b, gp: { A: 2, B: 2 }, poolA: pool(2, 0, 1), poolB: pool(2, 0, 2), next, common, players });
  const texts = notes.map((n) => n.text);
  assert.match(texts[0], /^Small sample: 2 and 2 games/);
  assert.ok(notes.some((n) => n.tone === 'warn' && /Both teams are 2–0 in Pool A: this game likely decides top spot/.test(n.text)));
  assert.ok(texts.includes('Both played Berwick College: RSC beat them by 12, TSS lost by 3.'));
  assert.ok(texts.includes('J. Smith (RSC) draws 5.5 fouls a game: watch the contact on their drives.'));
  assert.ok(texts.includes('TSS foul-prone: K. Lee (4.0 a game).'));

  const uneven = tournamentNotes({ a, b, gp: { A: 5, B: 5 }, poolA: pool(2, 1, 2), poolB: pool(3, 0, 1), next, common: [], players: [] });
  assert.deepEqual(uneven.map((n) => n.text), ['Pool A: Rowville Secondary College 2–1 (2nd), The Southport School 3–0 (1st).']);
  const final = tournamentNotes({ a, b, gp: { A: 5, B: 5 }, poolA: pool(2, 1, 2), poolB: pool(2, 1, 1), next: { type: 'FINAL' }, common: [], players: [] });
  assert.deepEqual(final, [], 'no pool stakes for a final');
});

test('pools: a drawn team missing from Genius\'s table is added from the results', () => {
  const withoutVic = pools.map((p) => ({ ...p, rows: p.rows.filter((r) => r.teamId !== VIC) }));
  const done = completePools(withoutVic, fixtures);
  const vic = done[1].rows.find((r) => r.teamId === VIC);
  assert.ok(vic.inferred);
  assert.equal(vic.name, 'Victoria Country');
  assert.equal(vic.code, 'VIC');
  const official = p1.rows.find((r) => r.teamId === VIC);
  assert.deepEqual([vic.wins, vic.losses, vic.pointsFor, vic.pointsAgainst], [official.wins, official.losses, official.pointsFor, official.pointsAgainst]);
  assert.equal(done[0].rows.length, pools[0].rows.length, 'other pool untouched');
  assert.deepEqual(completePools(pools, fixtures).map((p) => p.rows.length), pools.map((p) => p.rows.length), 'nothing added when complete');
});

test('pool tables: no positions before anyone has played', () => {
  const fresh = [{ label: 'Pool A', rows: [{ teamId: 'x', position: 1, wins: 0, losses: 0, pointsFor: 0, pointsAgainst: 0 }] }];
  assert.equal(poolTables(fresh, { data: [], includes: { resources: { entities: {} } } })[0].rows[0].position, null);
});
