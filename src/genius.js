// Tournament support: reads Genius Sports "hosted" stats pages (the widget Basketball Australia embeds on
// competitions.basketball) and turns them into the same Synergy-shaped objects the Big V side uses, like
// src/nbl1.js does for NBL1. That way the box score, season totals, stats table and Scout logic all work unchanged.
//
// Genius has no public JSON for this, so we parse the HTML pages, which send CORS `*` and are cached ~10 minutes
// by their CDN (so live games lag by up to 10 minutes). Pages used, all under
// https://hosted.dcd.shared.geniussports.com/<account>/en/competition/<id>/:
//   schedule                     every game: teams, scores, status, time, court
//   schedule?phaseName=<phase>   only the pool ("group phase") games; everything else is finals
//   standings[?phaseName&poolNumber]  one pool's table per page, plus the list of pools
//   match/<id>/boxscore          player lines + team totals
//   match/<id>/playbyplay        fouls drawn ("Foul on"), foul types, quarter scores, starters
// Pure functions only (no fetch), tested in Node against saved pages in test/fixtures/genius/.

export const GENIUS_HOST = 'https://hosted.dcd.shared.geniussports.com';

export const geniusUrl = (account, compId, path) => `${GENIUS_HOST}/${account}/en/competition/${compId}/${path}`;

// ---------- Small HTML helpers ----------

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
export function decode(s) {
  return s.replace(/&(#x[\da-f]+|#\d+|\w+);/gi, (m, e) => {
    if (e[0] === '#') return String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1)));
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}
const text = (html) => decode(String(html ?? '').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
const between = (s, start, end) => {
  const i = s.indexOf(start);
  if (i < 0) return '';
  const j = end ? s.indexOf(end, i + start.length) : -1;
  return s.slice(i + start.length, j < 0 ? undefined : j);
};
const num = (s) => {
  const n = parseInt(String(s).replace(/[^\d-]/g, ''), 10);
  return Number.isNaN(n) ? null : n;
};

const MONTHS = { Jan: 1, Feb: 2, Mar: 3, Apr: 4, May: 5, Jun: 6, Jul: 7, Aug: 8, Sep: 9, Oct: 10, Nov: 11, Dec: 12 };
const pad = (n) => String(n).padStart(2, '0');

// "Nov 30, 2026, 8:30 AM" (venue local time) -> "2026-11-30T08:30:00"
export function parseWhen(s) {
  const m = /([A-Z][a-z]{2})\w* (\d{1,2}), (\d{4}),? (\d{1,2}):(\d{2}) ?([AP]M)?/.exec(s ?? '');
  if (!m) return null;
  let h = Number(m[4]);
  if (m[6] === 'PM' && h !== 12) h += 12;
  if (m[6] === 'AM' && h === 12) h = 0;
  return `${m[3]}-${pad(MONTHS[m[1]])}-${pad(m[2])}T${pad(h)}:${m[5]}:00`;
}

// Venue wall-clock time -> UTC ("YYYY-MM-DDTHH:mm:ss"), for ordering and "has it started" checks.
export function localToUtc(local, timeZone) {
  if (!local) return null;
  const guess = new Date(`${local}Z`);
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(guess).map((x) => [x.type, x.value]));
  const offset = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - guess.getTime();
  return new Date(guess.getTime() - offset).toISOString().slice(0, 19);
}

// "32:28" -> 1948
const seconds = (mmss) => {
  const m = /(\d+):(\d+)/.exec(mmss ?? '');
  return m ? Number(m[1]) * 60 + Number(m[2]) : 0;
};
const isoMinutes = (sec) => `PT${Math.floor(sec / 60)}M${sec % 60}S`;

// ---------- Competition name ----------

// The first <h3> on every hosted page is the competition, e.g. "Foot Locker School Championships Men".
export const parseTitle = (html) => text(/<h3>([\s\S]*?)<\/h3>/.exec(html)?.[1] ?? '');

// ---------- Schedule ----------

// Genius match status -> Synergy's, so gameState() etc. work. Anything we don't recognise while a game
// has a status other than scheduled/complete is treated as in progress.
export function statusOf(geniusStatus) {
  const s = (geniusStatus ?? '').toUpperCase();
  if (/COMPLETE|FINISHED|CONFIRMED/.test(s)) return 'CONFIRMED';
  if (/CANCEL|POSTPON|ABANDON|FORFEIT/.test(s)) return 'CANCELLED';
  if (!s || /SCHEDULED|NOT_?STARTED|UPCOMING/.test(s)) return 'SCHEDULED';
  return 'IN_PROGRESS';
}

function scheduleTeam(part) {
  const id = /\/team\/(\d+)/.exec(part)?.[1];
  if (!id) return null; // "To be determined" (finals before the pools finish)
  return {
    id,
    name: text(/class="team-name-full">([\s\S]*?)<\/span>/.exec(part)?.[1]),
    code: text(/class="team-name-code">([\s\S]*?)<\/span>/.exec(part)?.[1]),
    score: num(text(/class="fake-cell">([\s\S]*?)<\/div>/.exec(part)?.[1] ?? '')),
  };
}

// -> [{ id, status, start (venue local), venue, home, away }] in page order. home/away null when not decided yet.
export function parseSchedule(html) {
  return html.split('<div class="match-wrap ').slice(1).map((chunk) => {
    const id = /id\s*=\s*"extfix_(\d+)"/.exec(chunk)?.[1];
    if (!id) return null;
    return {
      id,
      status: statusOf(/^STATUS_(\w+)/.exec(chunk)?.[1]),
      start: parseWhen(text(/class="match-time">[\s\S]*?<span>([\s\S]*?)<\/span>/.exec(chunk)?.[1])),
      venue: text(/class\s*=\s*"venuename">([\s\S]*?)<\/span>/.exec(chunk)?.[1]),
      home: scheduleTeam(between(chunk, '<div class="home-team">', '<div class="team-divide">')),
      away: scheduleTeam(between(chunk, '<div class="away-team">', '<div class="sched-link">')),
    };
  }).filter(Boolean);
}

// ---------- Standings ----------

// -> { pools: [{ label, phase, number, current }], rows: [...] } where rows is the table on this page
// (one pool). A competition without pools has no pool links and a single table.
export function parseStandings(html) {
  const pools = [...html.matchAll(/<a href="[^"]*standings\?([^"]*)"\s*class\s*=\s*"menuoption([^"]*)">([\s\S]*?)<\/a>/g)].map((m) => {
    const q = new URLSearchParams(decode(m[1]));
    return { label: text(m[3]), phase: q.get('phaseName'), number: q.get('poolNumber'), current: /currentoption/.test(m[2]) };
  }).filter((p) => p.phase);
  const rows = [];
  const seen = new Set();
  // The same table is printed twice (desktop + mobile layouts): keep the first copy of each team.
  for (const m of html.matchAll(/<tr class="standings_team_(\d+)">([\s\S]*?)<\/tr>/g)) {
    if (seen.has(m[1])) continue;
    seen.add(m[1]);
    const cell = (cls) => num(text(new RegExp(`class="STANDINGS_${cls}"\\s*>([\\s\\S]*?)</td>`).exec(m[2])?.[1] ?? ''));
    rows.push({
      teamId: m[1],
      position: num(text(/<td>([\s\S]*?)<\/td>/.exec(m[2])?.[1])),
      name: text(/class="team-name-full">([\s\S]*?)<\/span>/.exec(m[2])?.[1]),
      code: text(/class="team-name-code">([\s\S]*?)<\/span>/.exec(m[2])?.[1]),
      points: cell('standingPoints'),
      wins: cell('won') ?? 0,
      losses: cell('lost') ?? 0,
      pointsFor: cell('scoredFor') ?? 0,
      pointsAgainst: cell('scoredAgainst') ?? 0,
    });
  }
  return { pools, rows };
}

// ---------- Box score ----------

// Genius column label -> Synergy statistic name. Percentages are recomputed, so they're skipped.
const BOX_COLUMNS = {
  AST: 'assists', BLK: 'blocks', FGA: 'fieldGoalsAttempted', FGM: 'fieldGoalsMade', PF: 'foulsTotal',
  FTA: 'freeThrowsAttempted', FTM: 'freeThrowsMade', Pts: 'points', DEF: 'reboundsDefensive', OFF: 'reboundsOffensive',
  REB: 'rebounds', STL: 'steals', '3PA': 'pointsThreeAttempted', '3PM': 'pointsThreeMade', TO: 'turnovers', '+/-': 'plusMinus',
};

function boxLine(cells, headers) {
  const s = {};
  let sec = 0;
  headers.forEach((h, i) => {
    if (h === 'Mins') sec = seconds(cells[i]);
    else if (BOX_COLUMNS[h]) s[BOX_COLUMNS[h]] = num(cells[i]) ?? 0;
  });
  s.pointsTwoMade = (s.fieldGoalsMade ?? 0) - (s.pointsThreeMade ?? 0);
  s.pointsTwoAttempted = (s.fieldGoalsAttempted ?? 0) - (s.pointsThreeAttempted ?? 0);
  return { s, sec };
}

// -> { home: {id, name, score}, away, teams: [{ id, name, players: [{personId, bib, name, sec, stats}], totals }] }
// teams are in page order (home first).
export function parseBoxScore(html) {
  const head = (cls) => {
    const block = between(html, `<div class="${cls}-wrapper team-box">`, cls === 'home' ? 'class="vs-label"' : 'class="details"');
    return {
      id: /\/team\/(\d+)/.exec(block)?.[1] ?? null,
      name: text(/class="name">([\s\S]*?)<\/span>/.exec(block)?.[1]),
      score: num(text(/class="score">([\s\S]*?)<\/div>/.exec(block)?.[1] ?? '')),
    };
  };
  const teams = [...html.matchAll(/<a href\s*=\s*"[^"]*\/team\/(\d+)[^"]*">\s*<h4>([\s\S]*?)<\/h4>\s*<\/a>([\s\S]*?)<\/table>/g)].map((m) => {
    const table = m[3];
    const headers = [...between(table, '<thead>', '</thead>').matchAll(/<th[^>]*>([\s\S]*?)<\/th>/g)].map((h) => text(h[1]));
    const cellsOf = (tr) => [...tr.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((c) => c[1]);
    const players = [...between(table, '<tbody>', '</tbody>').matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)].map((r) => {
      const raw = cellsOf(r[1]);
      const cells = raw.map(text);
      const { s, sec } = boxLine(cells, headers);
      return {
        personId: /\/person\/(\d+)/.exec(r[1])?.[1] ?? null,
        bib: cells[headers.indexOf('No')] ?? '',
        name: cells[headers.indexOf('Player')] ?? '',
        sec,
        stats: s,
      };
    });
    const foot = /<tfoot>[\s\S]*?<tr[^>]*>([\s\S]*?)<\/tr>/.exec(table);
    const totals = foot ? boxLine(cellsOf(foot[1]).map(text), headers).s : null;
    return { id: m[1], name: text(m[2]), players, totals };
  });
  return { home: head('home'), away: head('away'), teams };
}

// ---------- Play-by-play ----------

// -> { periods: [[homePts, awayPts], ...] points scored in each period,
//      players: { 'side:bib': { fd, tech, unsp, dq, offensive, starter } }   side 1 = home, 2 = away
//      bench: { 1: { coachTech, benchTech, coachDq }, 2: {...} } }
// Every personal/offensive/unsportsmanlike foul is followed by a "Foul on <player>" entry for the player
// fouled: that's where fouls drawn come from (the box score doesn't have them). Technicals have none.
export function parsePlayByPlay(html) {
  const events = html.split('<div class="pbpa ').slice(1).map((chunk) => {
    const cls = chunk.slice(0, chunk.indexOf('"'));
    const action = /class="pbp-action">([\s\S]*?)<\/div>/.exec(chunk)?.[1] ?? '';
    const who = /<strong>\s*([^,<]*?)\s*,\s*([\s\S]*?)<\/strong>/.exec(action);
    const score = /class="pbpsc">\s*(\d+)\s*-\s*(\d+)/.exec(chunk);
    return {
      side: Number(/\bpbpt(\d)/.exec(cls)?.[1] ?? 0),
      type: /\bpbpty(\w+)/.exec(cls)?.[1] ?? '',
      period: Number(/\bper_(\d+)/.exec(cls)?.[1] ?? 0),
      bib: who ? text(who[1]) : null,
      desc: text(action.replace(/<strong>[\s\S]*?<\/strong>/, '')).replace(/^,\s*/, ''),
      score: score ? [Number(score[1]), Number(score[2])] : null,
    };
  });

  const players = {};
  const bench = { 1: { coachTech: 0, benchTech: 0, coachDq: 0 }, 2: { coachTech: 0, benchTech: 0, coachDq: 0 } };
  const player = (e) => (players[`${e.side}:${e.bib}`] ??= { fd: 0, tech: 0, unsp: 0, dq: 0, offensive: 0, starter: null });
  const ends = {};
  for (const e of events) {
    if (e.score && e.period) ends[e.period] = e.score;
    if (e.side !== 1 && e.side !== 2) continue;
    if (e.type === 'foulon' && e.bib) player(e).fd += 1;
    else if (e.type === 'foul') {
      if (e.bib) {
        const p = player(e);
        if (/technical/i.test(e.desc)) p.tech += 1;
        if (/unsportsmanlike/i.test(e.desc)) p.unsp += 1;
        if (/disqualif/i.test(e.desc)) p.dq += 1;
        if (/offensive/i.test(e.desc)) p.offensive += 1;
      } else if (/coach/i.test(e.desc)) {
        if (/disqualif/i.test(e.desc)) bench[e.side].coachDq += 1;
        else bench[e.side].coachTech += 1;
      } else if (/technical/i.test(e.desc)) bench[e.side].benchTech += 1;
    } else if (e.type === 'substitution' && e.bib) {
      // A player's first substitution tells us if they started: starters are subbed out first.
      const p = player(e);
      if (p.starter === null) p.starter = /\bout\b/i.test(e.desc);
    }
  }
  const last = Math.max(0, ...Object.keys(ends).map(Number));
  const periods = [];
  let prev = [0, 0];
  for (let p = 1; p <= last; p++) {
    const end = ends[p] ?? prev;
    periods.push([end[0] - prev[0], end[1] - prev[1]]);
    prev = end;
  }
  return { periods, players, bench };
}

// ---------- Synergy shapes ----------

function entity(team) {
  return { entityId: team.id, nameFullLocal: team.name, additionalNames: { nameShortLocal: team.code ?? '' }, images: [] };
}

// comp: { id, name, timeZone }. groupIds: Set of pool-game ids (null when the competition has no pools).
// Games whose teams aren't known yet (finals "To be determined") are left out, like cleanFixtures does.
export function fixturesFromSchedule(schedule, comp, groupIds = null) {
  const resources = {
    entities: {}, venues: {},
    seasons: { [comp.id]: { seasonId: comp.id, nameLocal: comp.name, competitionId: comp.id } },
    competitions: { [comp.id]: { competitionId: comp.id, nameLocal: comp.name } },
  };
  const data = [];
  for (const g of schedule) {
    if (!g.home || !g.away || !g.start || g.status === 'CANCELLED') continue;
    resources.entities[g.home.id] = entity(g.home);
    resources.entities[g.away.id] = entity(g.away);
    const venueId = g.venue ? `${comp.id}:${g.venue}` : null;
    if (venueId) resources.venues[venueId] = { venueId, nameLocal: g.venue };
    const final = Boolean(groupIds?.size) && !groupIds.has(g.id);
    data.push({
      fixtureId: g.id,
      fixtureType: final ? 'FINAL' : 'REGULAR',
      roundNumber: final ? null : g.start.slice(0, 10),
      status: g.status,
      startTimeLocal: g.start,
      startTimeUTC: localToUtc(g.start, comp.timeZone),
      venueId,
      seasonId: comp.id,
      competitors: [
        { entityId: g.home.id, isHome: true, score: g.home.score },
        { entityId: g.away.id, isHome: false, score: g.away.score },
      ],
    });
  }
  return { data, includes: { resources } };
}

// FIBA efficiency, what Synergy's `efficiency` is.
const efficiency = (s) => (s.points ?? 0) + (s.rebounds ?? 0) + (s.assists ?? 0) + (s.steals ?? 0) + (s.blocks ?? 0)
  - ((s.fieldGoalsAttempted ?? 0) - (s.fieldGoalsMade ?? 0)) - ((s.freeThrowsAttempted ?? 0) - (s.freeThrowsMade ?? 0)) - (s.turnovers ?? 0);

// One game in the same shape as api.getGame() (and nbl1's gameFromMatch): { fixture, people, teams, periods }.
// fixtures: fixturesFromSchedule() result; box/pbp: parseBoxScore()/parsePlayByPlay() results (pbp may be null).
export function gameFromPages(fixtureId, fixtures, box, pbp) {
  const f = fixtures.data.find((x) => x.fixtureId === fixtureId);
  if (!f) throw new Error('Game not found');
  // Only this game's teams/venue, so a saved game stays small.
  const r = fixtures.includes.resources;
  const pickRes = (bucket, ids) => Object.fromEntries(ids.filter((id) => bucket[id]).map((id) => [id, bucket[id]]));
  const fixture = {
    data: [f],
    includes: {
      resources: {
        entities: pickRes(r.entities, f.competitors.map((c) => c.entityId)),
        venues: pickRes(r.venues, [f.venueId]),
        seasons: r.seasons,
        competitions: r.competitions,
      },
    },
  };
  const persons = {};
  const people = [];
  const teams = [];
  const periods = [];
  const sideOf = (teamId) => (teamId === f.competitors[0].entityId ? 1 : 2);

  for (const t of box?.teams ?? []) {
    const side = sideOf(t.id);
    const mine = [];
    let teamSec = 0;
    for (const p of t.players) {
      const extra = pbp?.players[`${side}:${p.bib}`] ?? {};
      const played = p.sec > 0 || Object.values(p.stats).some((v) => v);
      const personId = p.personId ?? `${t.id}-${p.bib}`;
      persons[personId] = { personId, nameFullLocal: p.name };
      const tech = extra.tech ?? 0;
      const stats = {
        ...p.stats,
        foulsPersonal: (p.stats.foulsTotal ?? 0) - tech,
        foulsTechnical: tech,
        foulsUnsportsmanlike: extra.unsp ?? 0,
        foulsDisqualifying: extra.dq ?? 0,
        foulsOffensive: extra.offensive ?? 0,
        foulsDrawn: pbp ? extra.fd ?? 0 : undefined,
        minutes: isoMinutes(p.sec),
      };
      stats.efficiency = efficiency(stats);
      // Starters: their first substitution is "out"; someone who played and was never subbed played the whole game.
      const starter = played && (extra.starter ?? (pbp ? true : false));
      const row = { entityId: t.id, personId, bib: p.bib, isPlayer: true, participated: played, starter, statistics: stats };
      people.push(row);
      if (played) { mine.push(stats); teamSec += p.sec; }
    }
    const sum = (k) => mine.reduce((n, s) => n + (s[k] ?? 0), 0);
    const tot = t.totals ?? {};
    const b = pbp?.bench[side] ?? { coachTech: 0, benchTech: 0, coachDq: 0 };
    teams.push({
      entityId: t.id,
      statistics: {
        ...tot,
        // Team rebounds/turnovers are the official totals minus what the players got.
        reboundsTeamOffensive: (tot.reboundsOffensive ?? 0) - sum('reboundsOffensive'),
        reboundsTeamDefensive: (tot.reboundsDefensive ?? 0) - sum('reboundsDefensive'),
        reboundsTeamTotal: (tot.rebounds ?? 0) - sum('rebounds'),
        turnoversTeam: (tot.turnovers ?? 0) - sum('turnovers'),
        foulsTotal: sum('foulsTotal') + b.coachTech + b.benchTech + b.coachDq,
        foulsPersonal: sum('foulsPersonal'),
        foulsTechnical: sum('foulsTechnical'),
        foulsCoachTechnical: b.coachTech,
        foulsBenchTechnical: b.benchTech,
        foulsCoachDisqualifying: b.coachDq,
        foulsUnsportsmanlike: sum('foulsUnsportsmanlike'),
        foulsDisqualifying: sum('foulsDisqualifying'),
        foulsOffensive: sum('foulsOffensive'),
        foulsDrawn: pbp ? sum('foulsDrawn') : undefined,
        efficiency: sum('efficiency'),
        minutes: isoMinutes(teamSec),
      },
    });
  }
  for (const t of teams) {
    const opp = teams.find((o) => o !== t);
    t.statistics.pointsAgainst = opp?.statistics.points;
  }
  (pbp?.periods ?? []).forEach(([h, a], i) => {
    periods.push({ entityId: f.competitors[0].entityId, periodId: i + 1, statistics: { points: h } });
    periods.push({ entityId: f.competitors[1].entityId, periodId: i + 1, statistics: { points: a } });
  });
  return {
    fixture,
    people: { data: people, includes: { resources: { persons } } },
    teams: { data: teams, includes: {} },
    periods: { data: periods, includes: {} },
  };
}
