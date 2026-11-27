// Genius Sports hosted pages (tournaments), on saved real pages: U16 Women Nationals 2026 (comp 49109, finished,
// two pools then finals) and the 2026 School Championships Men draw (comp 50314, before it started).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  parseSchedule, parseTitle, parseStandings, parseBoxScore, parsePlayByPlay, parseWhen, localToUtc, statusOf,
  fixturesFromSchedule, gameFromPages, decode,
} from '../src/genius.js';
import { seasonTotals } from '../src/nbl1.js';
import { playerSeasonRows, boxScore, periodScores } from '../src/stats.js';
import { playerFouls, teamTechs } from '../src/scout.js';

const page = (n) => readFileSync(new URL(`./fixtures/genius/${n}.html`, import.meta.url), 'utf8');
const COMP = { id: '49109', name: 'U16 Women', timeZone: 'Australia/Melbourne' };
const schedule = parseSchedule(page('schedule-49109'));
const groupIds = new Set(parseSchedule(page('schedule-49109-group')).map((g) => g.id));
const fixtures = fixturesFromSchedule(schedule, COMP, groupIds);
const game = (id) => gameFromPages(id, fixtures, parseBoxScore(page(`boxscore-${id}`)), parsePlayByPlay(page(`playbyplay-${id}`)));

test('dates, times and statuses', () => {
  assert.equal(parseWhen('Nov 30, 2026, 8:30 AM'), '2026-11-30T08:30:00');
  assert.equal(parseWhen('Dec 1, 2026, 12:30 PM'), '2026-12-01T12:30:00');
  assert.equal(parseWhen('Jul 4, 2026, 12:05 AM'), '2026-07-04T00:05:00');
  // Gold Coast has no daylight saving (UTC+10); Melbourne in summer is UTC+11.
  assert.equal(localToUtc('2026-11-30T08:30:00', 'Australia/Brisbane'), '2026-11-29T22:30:00');
  assert.equal(localToUtc('2026-11-30T08:30:00', 'Australia/Melbourne'), '2026-11-29T21:30:00');
  assert.equal(statusOf('COMPLETE'), 'CONFIRMED');
  assert.equal(statusOf('SCHEDULED'), 'SCHEDULED');
  assert.equal(statusOf('IN_PROGRESS'), 'IN_PROGRESS');
  assert.equal(statusOf('CANCELLED'), 'CANCELLED');
  assert.equal(decode('Ball&#039;in &amp; co'), "Ball'in & co");
});

test('schedule: every game with teams, scores, time and court', () => {
  assert.equal(parseTitle(page('schedule-49109')), 'U16 Women');
  assert.equal(schedule.length, 46);
  assert.ok(schedule.every((g) => g.status === 'CONFIRMED' && g.home && g.away && g.start && g.venue));
  assert.deepEqual(schedule.find((g) => g.id === '2857047'), {
    id: '2857047', status: 'CONFIRMED', start: '2026-07-08T12:00:00', venue: 'Court 5',
    home: { id: '199510', name: 'South Australia Country', code: 'SAC', score: 76 },
    away: { id: '199505', name: 'Tasmania', code: 'TAS', score: 81 },
  });
});

test('schedule before a tournament: finals are "to be determined"', () => {
  const men = parseSchedule(page('schedule-50314'));
  assert.equal(parseTitle(page('schedule-50314')), 'Foot Locker School Championships Men');
  assert.equal(men.length, 22);
  assert.ok(men.every((g) => g.status === 'SCHEDULED'));
  assert.equal(men.filter((g) => g.home && g.away).length, 12, '12 pool games drawn, 10 finals to come');
  assert.deepEqual(men[0].home, { id: '205944', name: 'Willetton Senior High School', code: 'WSH', score: null });
  assert.equal(men.at(-1).start, '2026-12-04T12:00:00');
  assert.equal(fixturesFromSchedule(men, { id: '50314', name: 'Men', timeZone: 'Australia/Brisbane' }).data.length, 12);
});

test('pools: pool games vs finals', () => {
  assert.equal(groupIds.size, 30, 'two pools of 6, round robin');
  assert.equal(fixtures.data.length, 46);
  assert.equal(fixtures.data.filter((f) => f.fixtureType === 'FINAL').length, 16);
  const f = fixtures.data.find((x) => x.fixtureId === '2857047');
  assert.equal(f.fixtureType, 'REGULAR');
  assert.equal(f.roundNumber, '2026-07-08');
  assert.equal(f.startTimeUTC, '2026-07-08T02:00:00');
  assert.equal(fixtures.includes.resources.entities['199505'].additionalNames.nameShortLocal, 'TAS');
});

test('standings: one pool per page, with the list of pools', () => {
  const p1 = parseStandings(page('standings-49109-pool1'));
  assert.deepEqual(p1.pools.map((p) => [p.label, p.number, p.current]), [['Group A', '2', false], ['Group B', '1', true]]);
  assert.ok(p1.pools.every((p) => p.phase === 'Group Phase'));
  assert.equal(p1.rows.length, 6, 'the duplicate mobile table is ignored');
  assert.deepEqual(p1.rows[0], {
    teamId: '199502', position: 1, name: 'Victoria Country', code: 'VIC', points: 10, wins: 5, losses: 0, pointsFor: 376, pointsAgainst: 265,
  });
  const p2 = parseStandings(page('standings-49109-pool2'));
  assert.deepEqual(p2.rows.map((r) => r.code), ['VIM', 'QLS', 'SAC', 'TAS', 'NSC', 'WAC']);
  assert.ok(p2.rows.every((r) => r.wins + r.losses === 5));
});

test('box score: player lines add up to the official team totals', () => {
  const box = parseBoxScore(page('boxscore-2857047'));
  assert.deepEqual(box.home, { id: '199510', name: 'South Australia Country', score: 76 });
  assert.deepEqual(box.away, { id: '199505', name: 'Tasmania', score: 81 });
  assert.deepEqual(box.teams.map((t) => t.id), ['199510', '199505']);
  const elle = box.teams[0].players.find((p) => p.name === 'Elle MacDermot');
  assert.equal(elle.bib, '24');
  assert.equal(elle.personId, '2764697');
  assert.equal(elle.sec, 32 * 60 + 28);
  assert.equal(elle.stats.points, 19);
  assert.equal(elle.stats.fieldGoalsMade, 7);
  assert.equal(elle.stats.pointsThreeMade, 2);
  assert.equal(elle.stats.pointsTwoMade, 5);
  assert.equal(elle.stats.pointsTwoAttempted, 6);
  for (const t of box.teams) {
    for (const k of ['points', 'fieldGoalsMade', 'freeThrowsMade', 'assists', 'foulsTotal']) {
      assert.equal(t.players.reduce((n, p) => n + p.stats[k], 0), t.totals[k], `${t.name} ${k}`);
    }
  }
});

test('play-by-play: quarter scores, starters, fouls drawn', () => {
  const box = parseBoxScore(page('boxscore-2857047'));
  const pbp = parsePlayByPlay(page('playbyplay-2857047'));
  assert.deepEqual(pbp.periods, [[21, 14], [20, 22], [17, 19], [18, 26]]);
  assert.equal(pbp.periods.reduce((n, [h]) => n + h, 0), 76);
  for (const side of [1, 2]) {
    const mine = Object.entries(pbp.players).filter(([k]) => k.startsWith(`${side}:`));
    assert.equal(mine.filter(([, v]) => v.starter).length, 5, `side ${side} has 5 starters`);
  }
  // Every player foul has a "Foul on" for someone on the other team (no technicals in this game).
  const fd = (side) => Object.entries(pbp.players).filter(([k]) => k.startsWith(`${side}:`)).reduce((n, [, v]) => n + v.fd, 0);
  assert.equal(fd(1), box.teams[1].totals.foulsTotal);
  assert.equal(fd(2), box.teams[0].totals.foulsTotal);
  assert.equal(Object.values(pbp.players).reduce((n, v) => n + v.offensive, 0), 2);
});

test('play-by-play: coach technicals and unsportsmanlike fouls', () => {
  const coach = parsePlayByPlay(page('playbyplay-2857055'));
  assert.deepEqual(coach.bench[1], { coachTech: 1, benchTech: 0, coachDq: 0 });
  const unsp = parsePlayByPlay(page('playbyplay-2857057'));
  assert.equal(Object.values(unsp.players).reduce((n, v) => n + v.unsp, 0), 1);
});

test('game in the Synergy shape: box score, quarters and foul details', () => {
  const g = game('2857047');
  assert.equal(g.fixture.data[0].fixtureId, '2857047');
  const tas = g.teams.data.find((t) => t.entityId === '199505').statistics;
  assert.equal(tas.points, 81);
  assert.equal(tas.pointsAgainst, 76);
  assert.equal(tas.foulsDrawn, 17);
  assert.equal(playerFouls(tas), 21);
  const q = periodScores(g.periods.data);
  assert.deepEqual(q['199510'], [21, 20, 17, 18]);
  const rows = boxScore('199510', g.people.data, g.people.includes, g.teams.data.find((t) => t.entityId === '199510'));
  assert.equal(rows.players.filter((p) => p.starter).length, 5);
  assert.equal(rows.players.length, 10);
  assert.ok(rows.team, 'Team/Coach row from team rebounds');
  assert.equal(rows.totals[1], 76, 'PTS total');
  const elle = g.people.data.find((p) => p.personId === '2764697').statistics;
  assert.equal(elle.minutes, 'PT32M28S');
  assert.equal(elle.efficiency, 19 + 8 + 5 + 1 + 0 - 8 - 1 - 5);

  const c = game('2857055');
  const qls = c.teams.data.find((t) => t.entityId === '199503').statistics;
  assert.equal(qls.foulsCoachTechnical, 1);
  assert.equal(teamTechs(qls), 1);
  assert.equal(playerFouls(qls), qls.foulsTotal - 1, 'player fouls leave the coach technical out');
});

test('tournament totals: fouls drawn per game reach the stats rows', () => {
  const totals = seasonTotals([game('2857047'), game('2857055')]);
  const rows = playerSeasonRows(totals.players.data, totals.players.includes);
  const elle = rows.find((r) => r.name === 'Elle MacDermot');
  assert.equal(elle.gp, 1);
  assert.equal(elle.gs, 1);
  assert.equal(typeof elle.fd, 'number');
  assert.equal(elle.fdpg, elle.fd);
  const tas = totals.teams.data.find((t) => t.entityId === '199505').statistics;
  assert.equal(tas.games, 1);
  assert.equal(tas.foulsDrawn, 17);
  assert.equal(totals.teams.data.find((t) => t.entityId === '199503').statistics.foulsCoachTechnical, 1);
});
