// Tournament mode: the list of tournaments, plus the tournament-only logic (days, pools, common opponents,
// tournament referee notes). Everything else (box scores, totals, comparison, leaders, the league referee notes)
// reuses stats.js / scout.js on the Synergy-shaped data src/genius.js produces.
// Pure functions only, tested in Node.
import { recentGames, ordinal } from './scout.js';
import { gameState, startKey } from './stats.js';

// Adding a tournament = one entry here. `account` + division ids come from the Genius widget on the event's
// match-centre page (hosted.dcd.shared.geniussports.com/<account>/en/competition/<id>/...).
// `timeZone` is the venue's: Genius shows venue local times, and we need absolute times to order games and
// spot live ones.
export const TOURNAMENTS = [
  {
    id: 'school-champs-2026',
    name: 'School Champs 2026',
    account: 'AUSBA',
    timeZone: 'Australia/Brisbane', // Gold Coast
    divisions: [{ id: '50314', name: 'Championship Men' }, { id: '50315', name: 'Championship Women' }],
  },
  {
    id: 'u16-nationals-2026',
    name: 'U16 Nationals 2026',
    account: 'AUSBA',
    timeZone: 'Australia/Melbourne',
    divisions: [{ id: '49066', name: 'U16 Men' }, { id: '49109', name: 'U16 Women' }],
  },
];

const WEEKDAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTH = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dayParts = (day) => {
  const [y, m, d] = day.split('-').map(Number);
  return { wd: WEEKDAY[new Date(Date.UTC(y, m - 1, d)).getUTCDay()], d, mon: MONTH[m - 1] };
};
export const dayLabel = (day) => { const p = dayParts(day); return `${p.wd} ${p.d}`; };
export const longDayLabel = (day) => { const p = dayParts(day); return `${p.wd} ${p.d} ${p.mon}`; };

// schedule: parseSchedule() entries; isFinal(id) says whether a game is a final.
// -> [{ day, label, sub }] in date order, sub = what's on that day.
export function tournamentDays(schedule, isFinal) {
  const days = new Map();
  for (const g of schedule) {
    if (!g.start) continue;
    const day = g.start.slice(0, 10);
    const d = days.get(day) ?? { pool: 0, finals: 0 };
    d[isFinal(g.id) ? 'finals' : 'pool'] += 1;
    days.set(day, d);
  }
  return [...days.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([day, d]) => ({
    day,
    label: dayLabel(day),
    sub: d.finals && d.pool ? 'Pools & finals' : d.finals ? 'Finals' : 'Pool games',
  }));
}

// The day of the most recent game that has started (or finished); before the tournament, the first day.
// entries need { start, startUtc, status }.
export function defaultDay(entries, nowUtc) {
  const started = entries
    .filter((g) => g.start && (g.status === 'CONFIRMED' || g.status === 'IN_PROGRESS' || (g.startUtc && g.startUtc <= nowUtc)))
    .sort((a, b) => (b.startUtc ?? b.start).localeCompare(a.startUtc ?? a.start));
  const first = entries.filter((g) => g.start).map((g) => g.start).sort()[0];
  return (started[0]?.start ?? first ?? '').slice(0, 10) || null;
}

// Genius's pool tables can miss a team that's drawn in the pool (School Champs Women 2026 Pool B left out
// Southport State High). Any team playing pool games against a pool's teams but in no table is added to that
// pool, its record worked out from the results, and flagged `inferred` so the page can say so.
export function completePools(pools, fixtures) {
  const poolOfTeam = new Map(pools.flatMap((p, i) => p.rows.map((r) => [r.teamId, i])));
  const added = pools.map(() => new Map());
  const regular = fixtures.data.filter((f) => f.fixtureType !== 'FINAL' && f.competitors.length === 2);
  for (const f of regular) {
    const [x, y] = f.competitors.map((c) => c.entityId);
    for (const [me, them] of [[x, y], [y, x]]) {
      if (poolOfTeam.has(me) || !poolOfTeam.has(them)) continue;
      const i = poolOfTeam.get(them);
      const e = fixtures.includes.resources.entities[me];
      if (!added[i].has(me)) {
        added[i].set(me, {
          teamId: me, position: null, name: e?.nameFullLocal ?? '', code: e?.additionalNames?.nameShortLocal ?? '',
          points: null, wins: 0, losses: 0, pointsFor: 0, pointsAgainst: 0, inferred: true,
        });
      }
      if (gameState(f.status) === 'final') {
        const row = added[i].get(me);
        const mine = f.competitors.find((c) => c.entityId === me);
        const other = f.competitors.find((c) => c.entityId !== me);
        row.pointsFor += Number(mine.score);
        row.pointsAgainst += Number(other.score);
        row[Number(mine.score) > Number(other.score) ? 'wins' : 'losses'] += 1;
      }
    }
  }
  return pools.map((p, i) => ({ ...p, rows: [...p.rows, ...added[i].values()] }));
}

// Each team's form (every tournament game, oldest first) and next game, for the pool tables.
export function poolTables(pools, fixtures) {
  const upcoming = fixtures.data
    .filter((f) => gameState(f.status) !== 'final')
    .sort((a, b) => startKey(a).localeCompare(startKey(b)));
  const code = (id) => fixtures.includes.resources.entities[id]?.additionalNames?.nameShortLocal || fixtures.includes.resources.entities[id]?.nameFullLocal || '';
  return pools.map((p) => ({
    label: p.label,
    // Before anyone has played, Genius lists every team as 1st: show no positions until there are results.
    rows: p.rows.map((r, _, all) => {
      const next = upcoming.find((f) => f.competitors.some((c) => c.entityId === r.teamId));
      const opp = next?.competitors.find((c) => c.entityId !== r.teamId);
      return {
        ...r,
        position: all.some((x) => x.wins + x.losses) ? r.position : null,
        played: r.wins + r.losses,
        form: recentGames(fixtures.data, fixtures.includes, r.teamId, Infinity).map((g) => (g.won ? 'W' : 'L')).reverse().join(''),
        next: next ? { id: next.fixtureId, opponent: code(opp.entityId), start: next.startTimeLocal, live: gameState(next.status) === 'live', final: next.fixtureType === 'FINAL' } : null,
      };
    }),
  }));
}

// teamId -> { label, position, wins, losses } from the pool tables.
export function poolOf(pools, teamId) {
  for (const p of pools) {
    const r = p.rows.find((x) => x.teamId === teamId);
    if (r) return { label: p.label, position: r.position, wins: r.wins, losses: r.losses };
  }
  return null;
}

// Teams both sides have played: the closest thing to head-to-head early in a tournament.
// -> [{ opponent, a: [results], b: [results] }] (recentGames rows, newest first).
export function commonOpponents(fixtures, includes, idA, idB) {
  const games = (id) => recentGames(fixtures, includes, id, Infinity);
  const ga = games(idA);
  const gb = games(idB);
  const oppIds = (gs) => gs.map((g) => opponentId(fixtures, g, gs === ga ? idA : idB));
  const idsA = oppIds(ga);
  const idsB = new Set(oppIds(gb));
  const out = [];
  const seen = new Set();
  idsA.forEach((opp, i) => {
    if (opp === idB || !idsB.has(opp) || seen.has(opp)) return;
    seen.add(opp);
    out.push({
      opponent: { id: opp, name: ga[i].opponent },
      a: ga.filter((_, j) => idsA[j] === opp),
      b: gb.filter((g) => opponentId(fixtures, g, idB) === opp),
    });
  });
  return out;
}

function opponentId(fixtures, game, teamId) {
  return fixtures.find((f) => f.fixtureId === game.id)?.competitors.find((c) => c.entityId !== teamId)?.entityId;
}

const n1 = (v) => (Math.round(v * 10) / 10).toFixed(1);
const margin = (g) => `${g.won ? 'beat them' : 'lost'} by ${Math.abs(g.scoreFor - g.scoreAgainst)}`;
const record = (p) => `${p.wins}–${p.losses}`;

// Tournament-only referee notes, shown before the usual ones (scout.js refereeNotes).
// a, b: { id, name, short }; gp: games played each; poolA/poolB: poolOf(); next: summarised next meeting
// (summariseFixture) or null; common: commonOpponents(); players: playerSeasonRows() rows for the tournament.
export function tournamentNotes({ a, b, gp, poolA, poolB, next, common, players }) {
  const notes = [];
  const fewest = Math.min(gp[a.id] ?? 0, gp[b.id] ?? 0);
  if (fewest < 4) {
    notes.push({ tone: 'info', text: `Small sample: ${gp[a.id] ?? 0} and ${gp[b.id] ?? 0} games played so far, so treat the ranks as a rough guide.` });
  }
  if (next && next.type !== 'FINAL' && poolA && poolB && poolA.label === poolB.label) {
    if (poolA.wins === poolB.wins && poolA.losses === poolB.losses) {
      const what = poolA.losses === 0 ? 'top spot in' : 'where they finish in';
      notes.push({ tone: 'warn', text: `Both teams are ${record(poolA)} in ${poolA.label}: this game likely decides ${what} the pool, and their finals draw.` });
    } else {
      notes.push({ tone: 'info', text: `${poolA.label}: ${a.name} ${record(poolA)} (${ordinal(poolA.position)}), ${b.name} ${record(poolB)} (${ordinal(poolB.position)}).` });
    }
  }
  for (const c of common) {
    const say = (t, gs) => `${t.short || t.name} ${gs.map(margin).join(' and ')}`;
    notes.push({ tone: 'info', text: `Both played ${c.opponent.name}: ${say(a, c.a)}, ${say(b, c.b)}.` });
  }
  for (const t of [a, b]) {
    const mine = players.filter((p) => p.teamId === t.id && p.gp);
    const drawer = mine.filter((p) => p.fdpg !== null && p.fdpg >= 4).sort((x, y) => y.fdpg - x.fdpg)[0];
    if (drawer) notes.push({ tone: 'info', text: `${drawer.name} (${t.short || t.name}) draws ${n1(drawer.fdpg)} fouls a game: watch the contact on their drives.` });
    const foulProne = mine.filter((p) => p.foulspg >= 3.5).sort((x, y) => y.foulspg - x.foulspg);
    if (foulProne.length) {
      notes.push({ tone: 'info', text: `${t.short || t.name} foul-prone: ${foulProne.slice(0, 3).map((p) => `${p.name} (${n1(p.foulspg)} a game)`).join(', ')}.` });
    }
  }
  return notes;
}
