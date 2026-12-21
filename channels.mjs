// A channel is <id>.json (name and eras) plus <id>.csv (shows), kept in a folder
// under channels/ with a posters/ directory. Related channels can share a folder.
import { readdirSync, readFileSync } from 'node:fs';
import { parseCsv } from './csv.mjs';

const DIR = new URL('./channels/', import.meta.url);
const DROP = new Set(['no', 'n', 'false', '0']);

export function channelFiles(dir = DIR) {
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .flatMap(({ name: folder }) => {
      const url = new URL(`${folder}/`, dir);
      return readdirSync(url)
        .filter((f) => f.endsWith('.json'))
        .map((f) => {
          const id = f.slice(0, -'.json'.length);
          return { id, folder, json: new URL(f, url), csv: new URL(`${id}.csv`, url) };
        });
    })
    .sort((a, b) => (a.id < b.id ? -1 : 1));
}

export function loadChannels(dir = DIR) {
  const channels = channelFiles(dir).map(({ id, folder, json, csv }) => {
    const shows = parseCsv(readFileSync(csv, 'utf8'))
      .filter((r) => /^tt\d+$/.test(r.imdb_id) && !DROP.has(r.include.toLowerCase()))
      .map((r) => ({ id: r.imdb_id, name: r.name, year: Number(r.year) }));
    return { id, folder, ...JSON.parse(readFileSync(json, 'utf8')), shows };
  });
  // "order" places a channel in the row. Channels without one go last, by id.
  return channels.sort((a, b) => (a.order ?? Infinity) - (b.order ?? Infinity));
}

// Cards that mix channels, from channels/mixers.json. "jr": true takes only the
// Jr. channels, false only the others, and leaving it out takes all of them.
// Every included show counts, whatever its year.
export function loadMixers(channels, dir = DIR) {
  const eras = JSON.parse(readFileSync(new URL('mixers.json', dir), 'utf8')).map((mixer) => {
    const shows = channels
      .filter((c) => mixer.jr === undefined || Boolean(c.jr) === mixer.jr)
      .flatMap((c) => c.shows);
    // A show on two channels is only listed once.
    return { ...mixer, shows: [...new Map(shows.map((s) => [s.id, s])).values()] };
  });
  return { id: 'mixers', folder: 'mixers', name: 'Stremio TV', eras };
}

// An era without "from" or "to" is open on that side.
export const inEra = (era) => (show) =>
  show.year >= (era.from ?? -Infinity) && show.year <= (era.to ?? Infinity);
