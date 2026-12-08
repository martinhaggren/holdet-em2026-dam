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

const rounds = new Set(teams.flatMap(team => team.history.map(h => h.round)));
for (const round of rounds) {
  if (round < 1) continue;
  const { items } = await get('/games/634/rounds/' + round + '/players');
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
      return { id: slot.playerId, name, countryCode, captain: slot.role === 'captain',
        value: player.price, change: player.priceChange };
    });
    console.log('Round %d, team %d: %d players', round, team.id, history.players.length);
  }
}
await mkdir('public/data', { recursive: true });
await writeFile('public/data/history.json', JSON.stringify({ updatedAt: new Date().toISOString(), teams }));
