# Plan

Show Big V stats the way I like: results by round (each game with final score, quarters and full box score), the ladder, player season stats, and a Scout report for refereeing a game between two teams.

## Decisions
- **Decided:** Static HTML/JS, no framework or build. Calls the NBL Synergy proxy directly (it allows CORS).
- **Decided:** Branding is "Pregame" (league-neutral, referees first): shot-clock look, amber `#ffb000` on warm near-black, Doto for the wordmark, uppercase tabs. Logo = a shot-clock display showing the alternating possession arrow (`src/mark.js`); `node app/make-icon.js` redraws `app/icon.png`/`icon.ico` from it. The Mac app and Windows shortcuts are named Pregame too (the installer removes the old "VBL Stats" ones); the repo, browser profile folder and `/__vblstats` check keep the old name.
- **Decided:** Results page (was Finals) with round tabs 1..N plus "Finals", like basketballvictoria.com.au/bigv/fixtures. All `fixtureType: FINAL` games go under Finals regardless of round number. Defaults to the round of the most recent game that has started. Games in a round are listed oldest first. Round is in the URL (`#/results/7`) so the game page's back link returns to it.
- **Decided:** Competition picker for all Big V comps, default Championship Men, remembered in localStorage.
- **Decided:** Box score columns match the official BV widget (MIN … EFF). PF = all fouls (`foulsTotal`), like the widget.
- **Decided:** Every decimal stat shows exactly 1 decimal place; percentages show "–" when there were no attempts.
- **Decided:** Three pages: Results, Ladder, Stats. Competition + season pickers in the header apply to all of them (season defaults to the current one).
- **Decided:** Ladder = Synergy standings (OVERALL), same numbers as /bigv/ladder incl. finals games. "Next" column only shows when a team has an upcoming game.
- **Decided:** Stats = player season stats like /bigv/statistics, but columns reordered (averages first, then shooting) and every column sortable by clicking its header instead of the Points/Rebounds/Assists/Blocks tabs. Team filter. "F" from the BV site is labelled FD (fouls drawn).
- **Decided:** Player season stats aren't saved in localStorage (~700 KB, would push saved games out).
- **Decided:** Finished games are saved in localStorage after first load (they never change); list falls back to last saved copy when the API is busy.
- **Decided:** Scout tab (`#/scout/<teamA>/<teamB>`) is the default page (empty hash and the logo go there): pick 2 teams in the selected division/season. Defaults to the next scheduled game, else the top two on the ladder; upcoming games are listed as quick picks. Everything is computed from data in `src/scout.js` (pure, tested), no hand-written text.
- **Decided:** Scout contents: matchup header (ladder spot, record, last 5 incl. finals, next meeting), rule-based referee notes, season averages side by side with league ranks, top-3 leaders per team (scoring, rebounding, assists, threes, fouls committed, fouls drawn), head-to-head with the last meeting vs season averages and every player's line, last 5 games per team.
- **Decided:** Scout head-to-head reaches back one season: until the teams have met 3 times this season it shows the last 5 meetings over this season and last (from the 3rd meeting on, this season's only). Last season's games are found in whichever division the teams were in then (team ids stay the same when they move division). A last meeting from last season is compared with last season's averages. Everything else in Scout is this season only.
- **Decided:** Anything from last season is marked in its own cool blue (`--prior`) with a year tag: head-to-head cards, the last-meeting breakdown, and the "Last meeting" referee note.
- **Decided:** Fouls in Scout = all player fouls (personal + offensive + technical + unsportsmanlike); team totals exclude coach/bench technicals. Team season averages include finals (the ladder doesn't).
- **Decided:** League dropdown (Big V / NBL1) in the header. NBL1 "competitions" are conference + gender (South Men, ... West Women) plus National Finals Men/Women. League and competition are remembered per league.
- **Decided:** NBL1 via a local proxy that sends an nbl1.com.au Origin (their API refuses other origins). The owner chose this knowing it gets around NBL1's restriction and may break.
- **Decided:** NBL1 season stats are summed from box scores (no full endpoint). NBL1 doesn't record fouls drawn, unsportsmanlike fouls, team rebounds or coach fouls: those show "–" or are hidden (FD column, Team/Coach row, "Draws fouls" leaders).
- **Decided:** NBL1 season totals: games that fail to load are retried once, then the page says how many are missing and the incomplete totals aren't cached (next visit retries). Complete totals are rebuilt after 5 min so new games count.
- **Decided:** Game times are compared/sorted by absolute UTC start (venue local time only for display), so NBL1's cross-time-zone conferences order correctly.
- **Open:** Captain "(C)" marker: not in the Synergy data we fetch, so it's left out.
- **Decided:** Runs as a desktop app via a shortcut (no install, no Electron): Edge app window + hidden local server, basketball icon (`app/icon.ico`). The app's browser profile has sync/implicit sign-in turned off.
- **Decided:** macOS support for the friend handover: `npm run install-app` builds a script-based `.app` (no signing needed since it's built locally). Only the launcher logic was tested (simulated on Windows); not yet run on a real Mac.
- **Decided:** Hosted online for phone use on GitHub Pages (public repo coneconomou/VBLstats). NBL1 goes through a free Cloudflare Worker copy of the serve.js proxy (only the github.io origin may read it). No disk cache there: finished games are marked browser-cacheable for a year instead.
