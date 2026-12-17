// A channel is channels/<id>.json (name and seasons) plus channels/<id>.csv (shows).
import { readdirSync, readFileSync } from 'node:fs';
import { parseCsv } from './csv.mjs';

const DIR = new URL('./channels/', import.meta.url);
const DROP = new Set(['no', 'n', 'false', '0']);

export function loadChannels(dir = DIR) {
  return readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((file) => {
      const id = file.slice(0, -'.json'.length);
      const shows = parseCsv(readFileSync(new URL(`${id}.csv`, dir), 'utf8'))
        .filter((r) => /^tt\d+$/.test(r.imdb_id) && !DROP.has(r.include.toLowerCase()))
        .map((r) => ({ id: r.imdb_id, name: r.name, year: Number(r.year) }));
      return { id, ...JSON.parse(readFileSync(new URL(file, dir), 'utf8')), shows };
    });
}

export const inSeason = (season) => (show) =>
  (season.from === undefined || show.year >= season.from) && (season.to === undefined || show.year <= season.to);
