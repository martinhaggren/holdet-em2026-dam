import { appendFile, mkdir, writeFile } from 'node:fs/promises';

const api = 'https://www.holdet.dk/api/fantasy';
const teamIds = [7340645, 7340648, 7341080, 7341534];

async function get(path) {
  const start = Date.now();
  let status;
  try {
    const response = await fetch(api + path, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(20000)
    });
    status = response.status;
    if (!response.ok) throw new Error('HTTP ' + status);
    const data = await response.json();
    if (data.pageInfo?.hasNextPage) throw new Error('Incomplete collection');
    return data;
  } catch (error) {
    throw new Error('Holdet ' + path + ': ' + error.message, { cause: error });
  } finally {
    console.log(new Date().toISOString(), path, status ?? 'no HTTP response', Date.now() - start + ' ms');
  }
}

const catalog = await get('/games/634/players');
const outPlayerIds = new Set(catalog.items.filter(player => player.isOut === true).map(player => player.id));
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
  const label = event.name.split('|')[0].trim();
  return {id, round:index + 1, start:event.start, home, away,
    label:home && away ? teamCode(home) + ' mot ' + teamCode(away) : label,
    score:reported ? result.join('–') : null, status:event.status, changedTeams:[]};
});

// Inspect raw event metadata and repeated participants without changing published data.
for (const round of new Set(matches.map(m => m.round))) {
  const fixtures = matches.filter(m => m.round === round);
  const counts = new Map();
  for (const m of fixtures) for (const id of [m.home,m.away]) if (id != null) counts.set(id,(counts.get(id) ?? 0)+1);
  console.log('Schedule round evidence', JSON.stringify({round, repeated:[...counts].filter(([,n])=>n>1).map(([id,n])=>({team:countryCodes.get(id),n})), fixtures:fixtures.map(m=>({id:m.id,label:m.label,start:m.start,knownParticipants:!!(m.home&&m.away)}))}));
}
console.log('Raw event metadata evidence', JSON.stringify(matches.filter(m=>m.score).slice(-4).map(m=>schedule._embedded.events[m.id])));
console.log('Schedule link metadata', JSON.stringify(schedule._links ?? {}));

const rounds = new Set(teams.flatMap(team => team.history.map(h => h.round)));
const latestRound = Math.max(...rounds);
for (const round of rounds) {
  if (round < 1) continue;
  const { items } = await get('/games/634/rounds/' + round + '/players');
  if (round === latestRound) console.log('Round player metadata evidence', JSON.stringify(items.slice(0,2)));
  const fixtures = matches.filter(m => m.round === round);
  const matchCounts = new Map();
  for (const match of fixtures) {
    for (const id of [match.home, match.away]) {
      if (id != null) matchCounts.set(id, (matchCounts.get(id) ?? 0) + 1);
    }
  }
  const changed = new Set(items.filter(p => Number.isFinite(p.priceChange) && p.priceChange !== 0).map(p => p.teamId));
  for (const match of fixtures) {
    const participants = [match.home, match.away].filter(id => id != null);
    match.roundChangedTeams = participants.filter(id => changed.has(id)).map(id => countryCodes.get(id)).filter(Boolean);
    match.multipleMatchTeams = participants.filter(id => matchCounts.get(id) > 1).map(id => countryCodes.get(id)).filter(Boolean);
    if (match.score && fixtures.every(m => m.home && m.away)) {
      match.changedTeams = participants.filter(id => changed.has(id) && matchCounts.get(id) === 1)
        .map(id => countryCodes.get(id)).filter(Boolean);
    }
  }
  if (round === 3) {
    const target = items.filter(p => ['FRO', 'POL'].includes(countryCodes.get(p.teamId)));
    console.log('Round 3 FRO/POL API evidence:', JSON.stringify(target.map(p => ({
      playerId:p.playerId, name:names.get(p.personId), teamId:p.teamId,
      country:countryCodes.get(p.teamId), price:p.price, priceChange:p.priceChange
    }))));
    console.log('Round 3 FRO/POL match evidence:', JSON.stringify(fixtures.filter(m =>
      [m.home,m.away].some(id => ['FRO','POL'].includes(countryCodes.get(id))))));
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
        ...(round === latestRound && outPlayerIds.has(slot.playerId) ? { isOut: true } : {}),
        value: player.price, change: player.priceChange };
    });
    console.log('Round %d, team %d: %d players', round, team.id, history.players.length);
  }
}
await mkdir('public/data', { recursive: true });
await writeFile('public/data/history.json', JSON.stringify({ updatedAt: new Date().toISOString(), teams, matches }));

if (process.env.GITHUB_STEP_SUMMARY) {
  const now = Date.now();
  const recent = matches.filter(match => {
    const age = now - Date.parse(match.start);
    return age >= 0 && age < 24 * 60 * 60 * 1000;
  });
  const lines = recent.map(match => [
    match.id, match.label, match.status ?? 'saknas', match.score ?? 'saknas',
    match.changedTeams.join(', ') || 'ingen säkert kopplad'
  ].join(' | '));
  await appendFile(process.env.GITHUB_STEP_SUMMARY, [
    '### Holdets uppgifter för matcher med avkast senaste dygnet',
    'Avläst ' + new Date(now).toISOString(), '',
    'Match-ID | Match | Status hos Holdet | Slutresultat | Värdeförändring för',
    '--- | --- | --- | --- | ---', ...lines, ''
  ].join('\n'));
}
