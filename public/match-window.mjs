// First throw-off per matchday, from Holdet /api/fantasy/schedules/634.
// UTC in December is one hour behind Stockholm. Later ties can have provisional times.
const firstStarts = {
  '2026-12-03': '15:30', '2026-12-04': '16:30', '2026-12-05': '15:30',
  '2026-12-06': '14:30', '2026-12-07': '15:30', '2026-12-08': '16:30',
  '2026-12-09': '17:00', '2026-12-10': '14:00', '2026-12-11': '14:30',
  '2026-12-12': '14:00', '2026-12-13': '14:30', '2026-12-14': '14:00',
  '2026-12-15': '14:00', '2026-12-16': '14:30', '2026-12-18': '16:45',
  '2026-12-20': '14:15'
};

export function matchWindowStart(now = new Date()) {
  // A matchday runs until 03:00 Stockholm time (02:00 UTC) the next day.
  const day = new Date(now.getTime() - 2 * 60 * 60 * 1000).toISOString().slice(0, 10);
  if (!firstStarts[day]) return null;
  const start = Date.parse(day + 'T' + firstStarts[day] + ':00Z');
  return now >= start ? start : null;
}

export function lastExpectedCheck(now = new Date()) {
  const cutoff = 60 * 60 * 1000;
  let latest = null;
  for (const [day, time] of Object.entries(firstStarts)) {
    const start = Date.parse(day + 'T' + time + ':00Z');
    const end = Date.parse(day + 'T02:00:00Z') + 24 * cutoff;
    const due = Math.min(now.getTime(), end) - cutoff;
    if (due >= start) latest = Math.max(latest ?? 0, due);
  }
  return latest;
}

export function nextMatchWindowStart(now = new Date()) {
  for (const [day, time] of Object.entries(firstStarts)) {
    const start = Date.parse(day + 'T' + time + ':00Z');
    if (start > now.getTime()) return start;
  }
  return null;
}

export function matchWindows() {
  return Object.entries(firstStarts).map(([day, time]) => ({
    start: Date.parse(day + 'T' + time + ':00Z'),
    end: Date.parse(day + 'T02:00:00Z') + 24 * 60 * 60 * 1000
  }));
}
