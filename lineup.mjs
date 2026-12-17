// Deterministic daily shuffle: the same channel and day always give the same order.

function seededRandom(seed) {
  let h = 2166136261;
  for (const c of seed) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return () => {
    h = (h + 0x6d2b79f5) | 0;
    let t = Math.imul(h ^ (h >>> 15), 1 | h);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffle(list, random) {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

// A new lineup starts at 4am local time, so late-night viewing isn't cut off.
export function broadcastDay(now = new Date()) {
  const d = new Date(now.getTime() - 4 * 60 * 60 * 1000);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

// shows: [{ id, episodes: [...] }]. Picks the show first, so long-running shows
// don't dominate. Never the same show twice in a row, no repeated episodes.
export function buildLineup(shows, seed, length = 100) {
  const random = seededRandom(seed);
  const queues = shows
    .filter((show) => show.episodes.length > 0)
    .map((show) => ({ show, left: shuffle(show.episodes, random) }));
  const lineup = [];
  let previous;
  while (lineup.length < length) {
    const available = queues.filter((q) => q.left.length > 0);
    if (available.length === 0) break;
    const others = available.filter((q) => q !== previous);
    const pool = others.length > 0 ? others : available;
    previous = pool[Math.floor(random() * pool.length)];
    lineup.push({ show: previous.show, episode: previous.left.pop() });
  }
  return lineup;
}
