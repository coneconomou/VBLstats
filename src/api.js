// Data for two leagues behind one interface (getSeasons, getSeasonFixtures, getStandings, getGame, ...).
//
// Big V: the BV site reads everything through NBL's cached proxy of the Synergy (Atrium Sports) API.
// It's public, sends CORS `*`, and caches ~2 minutes, so we can call it straight from the browser.
// Gotcha: when the upstream is busy it answers 200 with `"data": null` (and caches that for ~2 min),
// so every successful response is also saved locally and used as a fallback.
//
// NBL1: comes from NBL1's own "rosetta" API through our local server (serve.js /nbl1-api), or on the
// GitHub Pages site through the same thing as a Cloudflare Worker (worker/nbl1-proxy.js), then
// src/nbl1.js reshapes it to look like the Synergy data above.
import { cleanFixtures } from './stats.js';
import {
  NBL1_COMPETITIONS, seasonsFor, fixturesFromMatches, standingsFor, gameFromMatch, seasonTotals,
} from './nbl1.js';
import {
  geniusUrl, parseSchedule, parseTitle, parseStandings, parseBoxScore, parsePlayByPlay, fixturesFromSchedule, gameFromPages, localToUtc,
} from './genius.js';
import { completePools } from './tournament.js';

const BASE = 'https://prod.services.nbl.com.au/api_cache/bbv/synergy';
const STORE_PREFIX = 'vblstats.api.';

export class UnavailableError extends Error {}

function readStore(key) {
  try { return JSON.parse(localStorage.getItem(STORE_PREFIX + key)); } catch { return null; }
}

function writeStore(key, value) {
  try {
    localStorage.setItem(STORE_PREFIX + key, JSON.stringify(value));
  } catch {
    // Probably over quota: drop everything we saved and try once more.
    try {
      Object.keys(localStorage).filter((k) => k.startsWith(STORE_PREFIX)).forEach((k) => localStorage.removeItem(k));
      localStorage.setItem(STORE_PREFIX + key, JSON.stringify(value));
    } catch { /* storage unavailable, fine */ }
  }
}

async function fetchRoute(route, params) {
  const qs = new URLSearchParams({ route, format: 'true', ...params });
  const res = await fetch(`${BASE}?${qs}`, { headers: { 'x-quark-req-src': 'web-bbv' } });
  if (!res.ok) throw new Error(`Stats API error ${res.status}`);
  const json = await res.json();
  if (!Array.isArray(json.data)) throw new UnavailableError('The stats service is busy right now. Try again in a couple of minutes.');
  return { data: json.data, includes: json.includes ?? {} };
}

// Same TTL as the proxy's own cache: refetching sooner can't return anything newer, and the
// upstream throttles easily, so switching pages back and forth reuses what we already have.
const MEMO_MS = 2 * 60 * 1000;
const memo = new Map();

// Network first, saved copy if the network fails. `stale` tells the UI it's looking at saved data.
// `save: false` for big responses that would eat the localStorage quota (and evict saved games).
async function synergy(route, params = {}, { save = true } = {}) {
  const key = `${route}?${new URLSearchParams(params)}`;
  const hit = memo.get(key);
  if (hit && Date.now() - hit.at < MEMO_MS) return hit.promise;

  const promise = (async () => {
    try {
      const result = await fetchRoute(route, params);
      if (save) writeStore(key, result);
      return result;
    } catch (err) {
      memo.delete(key); // don't remember failures
      const saved = save && readStore(key);
      if (saved) return { ...saved, stale: true };
      throw err;
    }
  })();
  memo.set(key, { at: Date.now(), promise });
  return promise;
}

const bigv = {};

bigv.getSeasons = (competitionId) => synergy(`competitions/${competitionId}/seasons`);

// `save: false` skips the localStorage copy (Scout's search through last season's divisions).
bigv.getSeasonFixtures = (seasonId, { save = true } = {}) =>
  synergy(`seasons/${seasonId}/fixtures`, { limit: '500', include: 'entities,venues,competitions,seasons' }, { save })
    .then((r) => ({ ...r, data: cleanFixtures(r.data) }));

bigv.getStandings = (seasonId) =>
  synergy(`seasons/${seasonId}/standings`, { limit: '200', include: 'entities' });

bigv.getTeamSeasonStats = (seasonId) =>
  synergy(`statistics/for/entity/in/seasons/${seasonId}`, { limit: '100' });

bigv.getSeasonPlayerStats = (seasonId) =>
  synergy(`statistics/for/person/in/seasons/${seasonId}`, { limit: '1000', include: 'persons,entities' }, { save: false });

bigv.getGame = async (fixtureId) => {
  // A finished game never changes, so once we have it there's no need to hit the API again.
  const savedGame = readStore(`game.${fixtureId}`);
  if (savedGame) return savedGame;

  const [fixture, people, teams, periods] = await Promise.all([
    fetchRoute(`fixtures/${fixtureId}`, { include: 'entities,venues,competitions,seasons' }),
    fetchRoute(`statistics/for/person/in/fixtures/${fixtureId}`, { include: 'persons', limit: '200' }),
    fetchRoute(`statistics/for/entity/in/fixtures/${fixtureId}`),
    fetchRoute(`statistics/for/entity/in/fixtures/${fixtureId}/periods`, { limit: '100' }),
  ]);
  if (!fixture.data.length) throw new Error('Game not found');
  const game = { fixture, people, teams, periods };
  if (fixture.data[0].status === 'CONFIRMED' && people.data.length) writeStore(`game.${fixtureId}`, game);
  return game;
};

// ---------- NBL1 ----------

// Hosted online there's no local server, so use the Worker (its address is printed by npm run deploy-worker).
const NBL1_WORKER = 'https://vblstats-nbl1.vblstats.workers.dev';
const NBL1_BASE = globalThis.location?.hostname.endsWith('github.io') ? `${NBL1_WORKER}/nbl1-api/` : '/nbl1-api/';

const nbl1Memo = new Map();
const NBL1_MEMO_MS = 5 * 60 * 1000;

function rosetta(path) {
  const hit = nbl1Memo.get(path);
  if (hit && Date.now() - hit.at < NBL1_MEMO_MS) return hit.promise;
  const promise = fetch(NBL1_BASE + path)
    .then(async (res) => {
      if (!res.ok) {
        // 404 here means the page was opened without the app's local server (e.g. a static host).
        throw new Error(res.status === 404 ? 'NBL1 needs the Pregame app (its local server) running.' : `NBL1 data error ${res.status}`);
      }
      return (await res.json()).data ?? [];
    })
    .catch((err) => { nbl1Memo.delete(path); throw err; });
  nbl1Memo.set(path, { at: Date.now(), promise });
  return promise;
}

// The app only passes season ids around; rosetta needs the year + conference to fetch a season.
const nbl1Seasons = new Map();
function nbl1Season(seasonId) {
  const s = nbl1Seasons.get(seasonId);
  if (!s) throw new Error('Unknown NBL1 season: pick it again from the season list.');
  return s;
}

const nbl1 = {};

nbl1.getSeasons = async (competitionId) => {
  const comp = NBL1_COMPETITIONS.find((c) => c.id === competitionId);
  const seasons = seasonsFor(await rosetta('nbl1/seasons'), comp);
  for (const s of seasons) nbl1Seasons.set(s.seasonId, { ...s, comp });
  return { data: seasons, includes: {} };
};

nbl1.getSeasonFixtures = async (seasonId) => {
  const s = nbl1Season(seasonId);
  const matches = await rosetta(`nbl1/matches/in/season/${s.year}/regular/${s.conf}`);
  const fx = fixturesFromMatches(matches, seasonId);
  return { ...fx, data: cleanFixtures(fx.data) };
};

nbl1.getStandings = async (seasonId) => {
  const s = nbl1Season(seasonId);
  return standingsFor(await rosetta(`nbl1/standings/${s.year}/regular?limit=200`), s, s.comp);
};

nbl1.getGame = async (fixtureId) => {
  const [match] = await rosetta(`match/${fixtureId}/live/all`);
  if (!match) throw new Error('Game not found');
  return gameFromMatch(match);
};

// NBL1 has no full season-stats endpoint, so season stats are added up from every finished game's box score.
// The local server keeps finished games on disk, so only the first time is slow.
let onTotalsProgress = null;
export function setTotalsProgress(fn) { onTotalsProgress = fn; }

// Totals are rebuilt after NBL1_MEMO_MS so newly finished games get counted (rebuilding is quick:
// finished games come from the local server's disk cache). Incomplete totals are never kept, so the
// next visit retries the games that failed.
const totalsMemo = new Map();

async function loadGames(fixtureIds, onDone) {
  const games = [];
  const failed = [];
  let next = 0;
  // NBL1 takes 2-4 s per uncached game; 10 at a time makes a first full season ~1 min, still gentle on their API.
  const worker = async () => {
    while (next < fixtureIds.length) {
      const id = fixtureIds[next++];
      try { games.push(await nbl1.getGame(id)); } catch { failed.push(id); }
      onDone?.();
    }
  };
  await Promise.all(Array.from({ length: 10 }, worker));
  return { games, failed };
}

function nbl1Totals(seasonId) {
  const hit = totalsMemo.get(seasonId);
  if (hit && Date.now() - hit.at < NBL1_MEMO_MS) return hit.promise;

  const promise = (async () => {
    const fixtures = await nbl1.getSeasonFixtures(seasonId);
    const done = fixtures.data.filter((f) => f.status === 'CONFIRMED').map((f) => f.fixtureId);
    let finished = 0;
    const first = await loadGames(done, () => onTotalsProgress?.(++finished, done.length));
    // One retry for games that failed (usually a momentary hiccup upstream).
    const retry = first.failed.length ? await loadGames(first.failed) : { games: [], failed: [] };
    const totals = seasonTotals([...first.games, ...retry.games]);
    const incomplete = retry.failed.length ? { missing: retry.failed.length, total: done.length } : null;
    if (incomplete) forget();
    return {
      players: { ...totals.players, incomplete },
      teams: { ...totals.teams, incomplete },
    };
  })().catch((err) => { forget(); throw err; });
  // Only drop our own entry: a newer rebuild may have replaced it in the meantime.
  const forget = () => { if (totalsMemo.get(seasonId)?.promise === promise) totalsMemo.delete(seasonId); };
  totalsMemo.set(seasonId, { at: Date.now(), promise });
  return promise;
}

nbl1.getSeasonPlayerStats = async (seasonId) => (await nbl1Totals(seasonId)).players;
nbl1.getTeamSeasonStats = async (seasonId) => (await nbl1Totals(seasonId)).teams;

// ---------- Tournaments (Genius Sports hosted pages, see src/genius.js) ----------
// Straight from the browser: the pages send CORS `*`. Their CDN caches pages ~10 min, so refetching
// more often than every 2 minutes gains nothing.

const geniusMemo = new Map();
function geniusPage(url) {
  const hit = geniusMemo.get(url);
  if (hit && Date.now() - hit.at < MEMO_MS) return hit.promise;
  const promise = fetch(url)
    .then((res) => {
      if (!res.ok) throw new Error(`Tournament stats error ${res.status}`);
      return res.text();
    })
    .catch((err) => { geniusMemo.delete(url); throw err; });
  geniusMemo.set(url, { at: Date.now(), promise });
  return promise;
}

// One game: finished games are saved after the first load (they never change), live ones always refetched.
// The play-by-play (fouls drawn, quarters, starters) is only fetched once someone has played.
async function tournamentGame(url, id, fixtures, final) {
  if (final) {
    const saved = readStore(`genius.game.${id}`);
    if (saved) {
      // The box score never changes, but take pool/final etc. from the current schedule.
      saved.fixture.data[0] = fixtures.data.find((f) => f.fixtureId === id) ?? saved.fixture.data[0];
      return { game: saved, played: true };
    }
  }
  const box = parseBoxScore(await geniusPage(url(`match/${id}/boxscore`)));
  const played = box.teams.some((t) => t.players.some((p) => p.sec > 0));
  // Genius sometimes can't serve a game's play-by-play (a steady 500): keep the box score and go without
  // fouls drawn/quarters for that game, and don't save it so it's tried again next time.
  let pbp = null;
  if (played) pbp = await geniusPage(url(`match/${id}/playbyplay`)).then(parsePlayByPlay).catch(() => null);
  const game = gameFromPages(id, fixtures, box, pbp);
  if (final && played && pbp) writeStore(`genius.game.${id}`, game);
  return { game, played, noPlayByPlay: played && !pbp };
}

// The schedule + pools, saved so the tournament still opens (with saved games) when the network drops.
async function tournamentOutline(url, division) {
  try {
    const [scheduleHtml, standingsHtml] = await Promise.all([geniusPage(url('schedule')), geniusPage(url('standings'))]);
    const first = parseStandings(standingsHtml);
    const q = encodeURIComponent;
    // Each pool is its own standings page, and the plain page only lists the latest phase's pools. Once finals
    // start that's the bracket ("Elimination", no tables) and the pool phase isn't listed, so also try the usual
    // "Group Phase". Phases with real tables are the pool games; every other game is a final.
    const phases = [...new Set([...first.pools.map((p) => p.phase), 'Group Phase'])];
    const pools = [];
    const tablePhases = [];
    for (const phase of phases) {
      const page = phase === first.pools[0]?.phase ? first : parseStandings(await geniusPage(url(`standings?phaseName=${q(phase)}`)));
      const mine = page.pools.filter((p) => p.phase === phase); // an unknown phase gets the plain page back
      const tables = await Promise.all(mine.map(async (p) => ({
        label: p.label,
        rows: p.current ? page.rows : parseStandings(await geniusPage(url(`standings?phaseName=${q(phase)}&poolNumber=${p.number}`))).rows,
      })));
      const real = tables.filter((t) => t.rows.length);
      if (real.length) { pools.push(...real); tablePhases.push(phase); }
    }
    if (!pools.length && !first.pools.length && first.rows.length) pools.push({ label: 'Standings', rows: first.rows });
    const groupIds = (await Promise.all(tablePhases.map(async (phase) => parseSchedule(await geniusPage(url(`schedule?phaseName=${q(phase)}`))).map((g) => g.id)))).flat();
    const outline = { title: parseTitle(scheduleHtml) || division.name, schedule: parseSchedule(scheduleHtml), pools, groupIds };
    writeStore(`genius.outline.${division.id}`, outline);
    return outline;
  } catch (err) {
    const saved = readStore(`genius.outline.${division.id}`);
    if (saved) return { ...saved, stale: true };
    throw err;
  }
}

const tournamentMemo = new Map();
let onTournamentProgress = null;
export function setTournamentProgress(fn) { onTournamentProgress = fn; }

// Everything the tournament pages need for one division:
// { title, entries (schedule + startUtc/final/pool), fixtures, pools, isFinal(id), games {id: game}, totals,
//   missing (finished games that failed), noPlayByPlay (finished games without fouls drawn), stale }
export function getTournamentDivision(tournament, division, nowUtc) {
  const key = division.id;
  const hit = tournamentMemo.get(key);
  if (hit && Date.now() - hit.at < MEMO_MS) return hit.promise;

  const promise = (async () => {
    const url = (path) => geniusUrl(tournament.account, division.id, path);
    const outline = await tournamentOutline(url, division);
    const groupIds = new Set(outline.groupIds);
    const comp = { id: division.id, name: outline.title, timeZone: tournament.timeZone };
    const fixtures = fixturesFromSchedule(outline.schedule, comp, groupIds);
    const pools = completePools(outline.pools, fixtures);
    const poolOfTeam = Object.fromEntries(pools.flatMap((p) => p.rows.map((r) => [r.teamId, p.label])));
    const isFinal = (id) => groupIds.size > 0 && !groupIds.has(id);
    const entries = outline.schedule.map((g) => ({
      ...g,
      startUtc: localToUtc(g.start, tournament.timeZone),
      final: isFinal(g.id),
      pool: isFinal(g.id) ? null : poolOfTeam[g.home?.id] ?? poolOfTeam[g.away?.id] ?? null,
    }));

    // Finished and live games, plus scheduled ones that should have started (the page can lag behind):
    // if their box score has minutes in it, they're live.
    const soon = (e) => e.status === 'SCHEDULED' && e.startUtc && e.startUtc <= nowUtc
      && new Date(`${nowUtc}Z`) - new Date(`${e.startUtc}Z`) < 3 * 3600 * 1000;
    const wanted = entries.filter((e) => e.home && e.away && (e.status === 'CONFIRMED' || e.status === 'IN_PROGRESS' || soon(e)));
    const games = {};
    let missing = 0;
    let noPlayByPlay = 0;
    let done = 0;
    let next = 0;
    const worker = async () => {
      while (next < wanted.length) {
        const e = wanted[next++];
        try {
          const load = () => tournamentGame(url, e.id, fixtures, e.status === 'CONFIRMED');
          // One retry: Genius occasionally answers a single page with a 500.
          const result = await load().catch(load);
          const { game, played } = result;
          if (result.noPlayByPlay && e.status === 'CONFIRMED') noPlayByPlay += 1;
          if (played) {
            games[e.id] = game;
            if (e.status === 'SCHEDULED') {
              e.status = 'IN_PROGRESS';
              const f = fixtures.data.find((x) => x.fixtureId === e.id);
              if (f) f.status = 'IN_PROGRESS';
              game.fixture.data[0] = { ...game.fixture.data[0], status: 'IN_PROGRESS' };
            }
          }
        } catch {
          if (e.status === 'CONFIRMED') missing += 1;
        }
        onTournamentProgress?.(++done, wanted.length);
      }
    };
    // 6 at a time: a first load of a 22-game division takes ~15 s; finished games are saved after that.
    await Promise.all(Array.from({ length: 6 }, worker));

    const finished = entries.filter((e) => e.status === 'CONFIRMED' && games[e.id]).map((e) => games[e.id]);
    if (missing) forget(); // try the missing ones again next visit
    return {
      title: outline.title,
      entries,
      fixtures,
      pools,
      isFinal,
      games,
      totals: seasonTotals(finished),
      missing,
      noPlayByPlay,
      stale: Boolean(outline.stale),
    };
  })().catch((err) => { forget(); throw err; });
  const forget = () => { if (tournamentMemo.get(key)?.promise === promise) tournamentMemo.delete(key); };
  tournamentMemo.set(key, { at: Date.now(), promise });
  return promise;
}

// ---------- Public interface ----------

export const LEAGUES = { bigv: 'Big V', nbl1: 'NBL1' };
let league = 'bigv';
const sources = { bigv, nbl1 };
export function setLeague(l) { league = sources[l] ? l : 'bigv'; }
export const getLeague = () => league;

export const getSeasons = (...a) => sources[league].getSeasons(...a);
export const getSeasonFixtures = (...a) => sources[league].getSeasonFixtures(...a);
export const getStandings = (...a) => sources[league].getStandings(...a);
export const getTeamSeasonStats = (...a) => sources[league].getTeamSeasonStats(...a);
export const getSeasonPlayerStats = (...a) => sources[league].getSeasonPlayerStats(...a);
export const getGame = (...a) => sources[league].getGame(...a);
