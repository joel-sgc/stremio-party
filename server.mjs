// Live-TV style channels, each presented to Stremio as a series.
// Streams are fetched from AIOStreams and re-tagged with one shared bingeGroup.
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { broadcastDay, buildLineup } from './lineup.mjs';

const SHOWS = JSON.parse(readFileSync(new URL('./shows.json', import.meta.url)));
const CINEMETA = 'https://v3-cinemeta.strem.io';
const EPISODE_TTL = 12 * 60 * 60 * 1000;

const CHANNELS = [
  { id: 'disney-1998-2002', name: 'Disney Channel 1998-2002', from: 1998, to: 2002 },
  { id: 'disney-2003-2007', name: 'Disney Channel 2003-2007', from: 2003, to: 2007 },
  { id: 'disney-2008-2013', name: 'Disney Channel 2008-2013', from: 2008, to: 2013 },
  { id: 'disney-all', name: 'Disney Channel All Years', from: 1998, to: 2013 },
];

const manifest = {
  id: 'local.stremio-party',
  version: '0.1.0',
  name: 'Stremio Party',
  description: 'Live-TV style channels',
  resources: ['catalog', 'meta', 'stream'],
  types: ['series'],
  idPrefixes: ['party:'],
  catalogs: [{ type: 'series', id: 'party-channels', name: 'Party Channels' }],
};

const poster = (imdbId) => `https://images.metahub.space/poster/medium/${imdbId}/img`;

function describe(channel) {
  const shows = SHOWS.filter((s) => s.year >= channel.from && s.year <= channel.to);
  return {
    shows,
    preview: {
      id: `party:${channel.id}`,
      type: 'series',
      name: channel.name,
      poster: poster(shows[0].id),
      description: `Random reruns, reshuffled daily: ${shows.map((s) => s.name).join(', ')}.`,
    },
  };
}

// Lower sorts first: 720p, 1080p, SD or unlabelled, then above 1080p.
// Uncached debrid streams go last so autoplay never picks one first.
function rank(stream) {
  const text = `${stream.name ?? ''} ${stream.behaviorHints?.filename ?? ''}`;
  const uncached = text.includes('\u23f3') ? 10 : 0;
  if (/\b720p\b/i.test(text)) return uncached;
  if (/\b1080p\b/i.test(text)) return uncached + 1;
  if (/\b(1440p|2160p|4k)\b/i.test(text)) return uncached + 3;
  return uncached + 2;
}

// A video id carries its episode (party:<channel>:<imdb>:<season>:<episode>),
// so playback doesn't depend on which day's lineup it came from.
async function streamsFor(videoId, upstream) {
  const match = videoId.match(/^party:[a-z0-9-]+:(tt\d+:\d+:\d+)$/);
  if (!match) return [];
  const res = await fetch(`${upstream}/stream/series/${match[1]}.json`, {
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(`upstream returned ${res.status}`);
  const { streams = [] } = await res.json();
  return (
    streams
      // Drop info/error entries, which autoplay could otherwise pick.
      .filter((s) => s.url || s.infoHash)
      // Stable sort: AIOStreams' own order is kept within each rank.
      .sort((a, b) => rank(a) - rank(b))
      .map((s) => ({
        ...s,
        behaviorHints: { ...s.behaviorHints, bingeGroup: 'party-channel' },
      }))
  );
}

export function createAddon(aiostreamsUrl, { cinemeta = CINEMETA, now = () => new Date() } = {}) {
  const upstream = aiostreamsUrl.replace(/\/manifest\.json$/, '').replace(/\/$/, '');
  const cache = new Map();

  async function episodesOf(show) {
    const cached = cache.get(show.id);
    if (cached && Date.now() - cached.at < EPISODE_TTL) return cached.episodes;
    try {
      const res = await fetch(`${cinemeta}/meta/series/${show.id}.json`, {
        signal: AbortSignal.timeout(20_000),
      });
      if (!res.ok) throw new Error(`Cinemeta returned ${res.status}`);
      const { meta } = await res.json();
      const episodes = (meta?.videos ?? [])
        // Season 0 is specials; skip anything that hasn't aired.
        .filter((v) => v.season > 0 && !(new Date(v.released) > now()))
        .map((v) => ({
          season: v.season,
          episode: v.episode ?? v.number,
          name: v.name ?? v.title,
          thumbnail: v.thumbnail,
          overview: v.overview ?? v.description,
        }));
      cache.set(show.id, { at: Date.now(), episodes });
      return episodes;
    } catch (err) {
      console.error(`episodes for ${show.name}:`, err.message);
      // A stale list beats dropping the show.
      return cached?.episodes ?? [];
    }
  }

  async function metaFor(channel) {
    const { shows, preview } = describe(channel);
    const loaded = await Promise.all(shows.map(async (s) => ({ ...s, episodes: await episodesOf(s) })));
    const day = broadcastDay(now());
    const videos = buildLineup(loaded, `${channel.id}:${day}`).map(({ show, episode }, i) => ({
      id: `party:${channel.id}:${show.id}:${episode.season}:${episode.episode}`,
      title: `${show.name} S${episode.season}E${episode.episode}${episode.name ? ` - ${episode.name}` : ''}`,
      thumbnail: episode.thumbnail,
      overview: episode.overview,
      season: 1,
      episode: i + 1,
      // Synthetic dates: Stremio needs them in the past to autoplay.
      released: new Date(Date.UTC(2000, 0, i + 1)).toISOString(),
    }));
    if (videos.length === 0) throw new Error('no episodes available');
    return { ...preview, videos };
  }

  return createServer(async (req, res) => {
    const send = (status, body) => {
      res.writeHead(status, {
        'Content-Type': 'application/json',
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Headers': '*',
        // Keep clients from holding on to yesterday's lineup.
        'Cache-Control': 'max-age=900',
      });
      res.end(JSON.stringify(body));
    };

    try {
      const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
      console.log(new Date().toISOString(), path);
      if (path === '/manifest.json') return send(200, manifest);
      if (path === '/catalog/series/party-channels.json') {
        return send(200, { metas: CHANNELS.map((c) => describe(c).preview) });
      }
      const meta = path.match(/^\/meta\/series\/party:(.+)\.json$/);
      const channel = meta && CHANNELS.find((c) => c.id === meta[1]);
      if (channel) return send(200, { meta: await metaFor(channel) });
      const stream = path.match(/^\/stream\/series\/(.+)\.json$/);
      if (stream)
        return send(200, { streams: await streamsFor(stream[1], upstream) });
      send(404, { error: 'not found' });
    } catch (err) {
      // Never log the upstream URL: it carries the AIOStreams credentials.
      console.error('request failed:', err.message);
      send(502, { streams: [] });
    }
  });
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { AIOSTREAMS_URL, PORT = 7080 } = process.env;
  if (!AIOSTREAMS_URL) {
    console.error('Set AIOSTREAMS_URL to your AIOStreams manifest URL.');
    process.exit(1);
  }
  createAddon(AIOSTREAMS_URL).listen(PORT, () =>
    console.log(`Listening on port ${PORT}`),
  );
}
