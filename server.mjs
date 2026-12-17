// Live-TV style channels. Each TV channel is one Stremio "series", and its
// seasons are year ranges. Streams come from AIOStreams and are re-tagged with
// one shared bingeGroup.
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { broadcastDay, buildLineup } from './lineup.mjs';
import { inSeason, loadChannels } from './channels.mjs';
import { airedEpisodes, fetchSeries, mapLimit, CINEMETA } from './cinemeta.mjs';

const EPISODE_TTL = 12 * 60 * 60 * 1000;

const manifest = {
  id: 'local.stremio-party',
  version: '0.3.0',
  name: 'Stremio Party',
  description: 'Live-TV style channels',
  resources: ['catalog', 'meta', 'stream'],
  types: ['series'],
  idPrefixes: ['party:'],
  catalogs: [{ type: 'series', id: 'party-channels', name: 'Party Channels' }],
};

const poster = (imdbId) => `https://images.metahub.space/poster/medium/${imdbId}/img`;

// Stremio can't name seasons, so the description explains what each number holds.
function previewOf(channel) {
  const seasons = channel.seasons.map((s) => `Season ${s.number}: ${s.label}`).join('. ');
  return {
    id: `party:${channel.id}`,
    type: 'series',
    name: channel.name,
    poster: poster(channel.poster),
    description: `Random reruns, reshuffled daily. ${seasons}.`,
  };
}

// Lower sorts first: 720p, 1080p, SD or unlabelled, then above 1080p.
// Uncached debrid streams go last so autoplay never picks one first.
function rank(stream) {
  const text = `${stream.name ?? ''} ${stream.behaviorHints?.filename ?? ''}`;
  const uncached = text.includes('⏳') ? 10 : 0;
  if (/\b720p\b/i.test(text)) return uncached;
  if (/\b1080p\b/i.test(text)) return uncached + 1;
  if (/\b(1440p|2160p|4k)\b/i.test(text)) return uncached + 3;
  return uncached + 2;
}

// A video id carries its episode (party:<channel>:<season>:<imdb>:<s>:<e>),
// so playback doesn't depend on which day's lineup it came from.
async function streamsFor(videoId, upstream) {
  const match = videoId.match(/^party:[a-z0-9-]+:\d+:(tt\d+:\d+:\d+)$/);
  if (!match) return [];
  const res = await fetch(`${upstream}/stream/series/${match[1]}.json`, {
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(`upstream returned ${res.status}`);
  const { streams = [] } = await res.json();
  return streams
    // Drop info/error entries, which autoplay could otherwise pick.
    .filter((s) => s.url || s.infoHash)
    // Stable sort: AIOStreams' own order is kept within each rank.
    .sort((a, b) => rank(a) - rank(b))
    .map((s) => ({ ...s, behaviorHints: { ...s.behaviorHints, bingeGroup: 'party-channel' } }));
}

export function createAddon(
  aiostreamsUrl,
  { cinemeta = CINEMETA, now = () => new Date(), channels = loadChannels() } = {},
) {
  const upstream = aiostreamsUrl.replace(/\/manifest\.json$/, '').replace(/\/$/, '');
  const cache = new Map();

  async function episodesOf(show) {
    const cached = cache.get(show.id);
    if (cached && Date.now() - cached.at < EPISODE_TTL) return cached.episodes;
    try {
      const episodes = airedEpisodes(await fetchSeries(show.id, cinemeta), now());
      cache.set(show.id, { at: Date.now(), episodes });
      return episodes;
    } catch (err) {
      console.error(`episodes for ${show.name}:`, err.message);
      // A stale list beats dropping the show.
      return cached?.episodes ?? [];
    }
  }

  const load = (shows) => mapLimit(shows, 8, async (s) => ({ ...s, episodes: await episodesOf(s) }));

  async function metaFor(channel) {
    const loaded = await load(channel.shows);
    const day = broadcastDay(now());
    const videos = channel.seasons.flatMap((season) => {
      const seed = `${channel.id}:${season.number}:${day}`;
      return buildLineup(loaded.filter(inSeason(season)), seed).map(({ show, episode }, i) => ({
        id: `party:${channel.id}:${season.number}:${show.id}:${episode.season}:${episode.episode}`,
        title: `${show.name} S${episode.season}E${episode.episode}${episode.name ? ` - ${episode.name}` : ''}`,
        thumbnail: episode.thumbnail,
        overview: episode.overview,
        season: season.number,
        episode: i + 1,
        // Synthetic dates: Stremio needs them in the past to autoplay.
        released: new Date(Date.UTC(2000, 0, 1, 0, 0, season.number * 1000 + i)).toISOString(),
      }));
    });
    if (videos.length === 0) throw new Error('no episodes available');
    return { ...previewOf(channel), videos };
  }

  const server = createServer(async (req, res) => {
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
        return send(200, { metas: channels.map(previewOf) });
      }
      const meta = path.match(/^\/meta\/series\/party:(.+)\.json$/);
      const channel = meta && channels.find((c) => c.id === meta[1]);
      if (channel) return send(200, { meta: await metaFor(channel) });
      const stream = path.match(/^\/stream\/series\/(.+)\.json$/);
      if (stream) return send(200, { streams: await streamsFor(stream[1], upstream) });
      send(404, { error: 'not found' });
    } catch (err) {
      // Never log the upstream URL: it carries the AIOStreams credentials.
      console.error('request failed:', err.message);
      send(502, { streams: [] });
    }
  });

  // Fetching episode lists ahead of time keeps the first channel load quick.
  server.warm = () => load(channels.flatMap((c) => c.shows));
  return server;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { AIOSTREAMS_URL, PORT = 7080 } = process.env;
  if (!AIOSTREAMS_URL) {
    console.error('Set AIOSTREAMS_URL to your AIOStreams manifest URL.');
    process.exit(1);
  }
  const server = createAddon(AIOSTREAMS_URL);
  server.listen(PORT, () => console.log(`Listening on port ${PORT}`));
  server.warm();
  setInterval(server.warm, EPISODE_TTL + 60_000).unref();
}
