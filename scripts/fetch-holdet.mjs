import { mkdir, writeFile } from 'node:fs/promises';

const api = 'https://www.holdet.dk/api/fantasy';
const teamIds = [7340645, 7340648, 7341080, 7341534];

async function get(path) {
  const response = await fetch(api + path, {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(20000)
  });
  if (!response.ok) throw new Error(path + ': HTTP ' + response.status);
  const data = await response.json();
  if (data.pageInfo?.hasNextPage) throw new Error('Incomplete collection: ' + path);
  return data;
}

const catalog = await get('/games/634/players');
const countryCodes = new Map(Object.values(catalog._embedded.teams).map(team =>
  [team.id, team.abbreviation?.trim().toUpperCase()]
));
const names = new Map(Object.values(catalog._embedded.persons).map(person =>
  [person.id, [person.firstName, person.lastName].filter(Boolean).join(' ')]
));
const teams = await Promise.all(teamIds.map(async id => {
  const path = '/fantasyteams/' + id + '/history';
  const { items } = await get(path);
  if (!items?.length || !items.every(h => h.fantasyTeamId === id &&
      Number.isFinite(h.assets?.value) && Number.isInteger(h.round))) {
    throw new Error('Invalid history for team ' + id);
  }
  return { id, source: api + path, history: items.sort((a,b) => a.round - b.round) };
}));

// Match scores and player values arrive independently. Keep their evidence separate.
const schedule = await get('/schedules/634');
// Independently verified final scores, used until Holdet reports the result.
const verifiedResults = {
  50873: { score: '29–35', source: 'WP SportoweFakty',
    url: 'https://sportowefakty.wp.pl/pilka-reczna/1288426/polki-nie-daly-sie-zaskoczyc-cenna-wygrana-na-me' }
};
const matches = schedule.events.map(id => {
  const event = schedule._embedded.events[id];
  const start = Date.parse(event.start);
  const index = schedule.rounds.findIndex(r => start >= Date.parse(r.close) && start < Date.parse(r.end));
  if (index < 0) throw new Error('No fantasy round for match ' + id);
  const participant = type => event.participants.find(p => p.type === type)?.teamId;
  const home = participant('home'), away = participant('away');
  const teamCode = id => schedule._embedded.teams[id]?.abbreviation;
  const result = [event.properties?.homeScore, event.properties?.awayScore];
  const reported = event.status === 'finished' && result.every(n => n != null && /^\d+$/.test(String(n)));
  const fallback = reported ? null : verifiedResults[id];
  const label = event.name.split('|')[0].trim();
  return {id, round:index + 1, start:event.start, home, away,
    label:home && away ? teamCode(home) + ' mot ' + teamCode(away) : label,
    score:reported ? result.join('–') : fallback?.score ?? null,
    scoreSource:fallback?.source, scoreUrl:fallback?.url, status:event.status, changedTeams:[]};
});

const rounds = new Set(teams.flatMap(team => team.history.map(h => h.round)));
for (const round of rounds) {
  if (round < 1) continue;
  const { items } = await get('/games/634/rounds/' + round + '/players');
  const fixtures = matches.filter(m => m.round === round);
  const matchCounts = new Map();
  for (const match of fixtures) {
    for (const id of [match.home, match.away]) {
      if (id != null) matchCounts.set(id, (matchCounts.get(id) ?? 0) + 1);
    }
  }
  if (fixtures.every(m => m.home && m.away)) {
    const changed = new Set(items.filter(p => Number.isFinite(p.priceChange) && p.priceChange !== 0).map(p => p.teamId));
    for (const match of fixtures.filter(m => m.score)) {
      match.changedTeams = [match.home, match.away]
        .filter(id => changed.has(id) && matchCounts.get(id) === 1)
        .map(id => schedule._embedded.teams[id].abbreviation);
    }
  }
  const stats = new Map(items.map(p => [p.playerId, p]));
  if (stats.size !== items.length) throw new Error('Duplicate round player: ' + round);
  for (const team of teams) {
    const history = team.history.find(h => h.round === round);
    if (!history) continue;
    const lineup = await get('/fantasyteams/' + team.id + '/rounds/' + round + '/lineup');
    history.players = lineup.items.map(slot => {
      const player = stats.get(slot.playerId);
      const name = names.get(player?.personId);
      if (!name || !Number.isFinite(player.price) || !Number.isFinite(player.priceChange)) {
        throw new Error('Missing statistics for player ' + slot.playerId + ', round ' + round);
      }
      const countryCode = countryCodes.get(player.teamId);
      if (!/^[A-Z]{3}$/.test(countryCode ?? '')) {
        throw new Error('Missing country code for national team ' + player.teamId);
      }
      return { id: slot.playerId, name, countryCode, scheduledMatches:matchCounts.get(player.teamId), captain: slot.role === 'captain',
        value: player.price, change: player.priceChange };
    });
    console.log('Round %d, team %d: %d players', round, team.id, history.players.length);
  }
}
await mkdir('public/data', { recursive: true });
await writeFile('public/data/history.json', JSON.stringify({ updatedAt: new Date().toISOString(), teams, matches }));
