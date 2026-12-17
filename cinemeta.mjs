export const CINEMETA = 'https://v3-cinemeta.strem.io';

export async function fetchSeries(imdbId, base = CINEMETA) {
  const res = await fetch(`${base}/meta/series/${imdbId}.json`, { signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`Cinemeta returned ${res.status}`);
  return (await res.json()).meta;
}

// Regular episodes that have aired. Season 0 is specials.
export function airedEpisodes(meta, now = new Date()) {
  return (meta?.videos ?? [])
    .map((v) => ({
      season: v.season,
      episode: v.episode ?? v.number,
      name: v.name ?? v.title,
      thumbnail: v.thumbnail,
      overview: v.overview ?? v.description,
      released: v.released,
    }))
    .filter((v) => v.season > 0 && v.episode > 0 && !(new Date(v.released) > now));
}

export async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: limit }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i]);
      }
    }),
  );
  return out;
}
