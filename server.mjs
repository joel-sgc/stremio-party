// Live-TV style channels in one catalog row. Each channel era, and each mixer,
// is a Stremio "series" holding one lineup. Streams come from AIOStreams and are re-tagged with
// one shared bingeGroup.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { broadcastDay, buildLineup } from './lineup.mjs';
import { inEra, loadChannels, loadMixers } from './channels.mjs';
import { airedEpisodes, fetchSeries, mapLimit, CINEMETA } from './cinemeta.mjs';

const EPISODE_TTL = 12 * 60 * 60 * 1000;

const manifestFor = () => ({
  id: 'local.stremio-tv',
  version: '0.6.2',
  name: 'Stremio TV',
  description: 'Live-TV style channels',
  resources: ['catalog', 'meta', 'stream'],
  types: ['series'],
  idPrefixes: ['tv:'],
  catalogs: [{ type: 'series', id: 'tv-all', name: 'Stremio TV' }],
});

function previewOf(channel, era, baseUrl) {
  return {
    id: `tv:${channel.id}:${era.id}`,
    type: 'series',
    name:
      era.title ?? (era.label ? `${channel.name}: ${era.label}` : channel.name),
    poster: `${baseUrl}/posters/${channel.folder}/${era.poster}`,
    description:
      era.description ??
      `Random ${channel.name} reruns${era.from ? ` from ${era.from}-${era.to}` : ''}, reshuffled daily.`,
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

// A video id carries its episode (tv:<channel>:<era>:<imdb>:<s>:<e>),
// so playback doesn't depend on which day's lineup it came from.
async function streamsFor(videoId, upstream) {
  const match = videoId.match(/^tv:[a-z0-9-]+:[a-z0-9-]+:(tt\d+:\d+:\d+)$/);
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
        behaviorHints: { ...s.behaviorHints, bingeGroup: 'tv-channel' },
      }))
  );
}

export function createAddon(
  aiostreamsUrl,
  {
    cinemeta = CINEMETA,
    now = () => new Date(),
    channels = loadChannels(),
    mixers = loadMixers(channels),
  } = {},
) {
  const upstream = aiostreamsUrl
    .replace(/\/manifest\.json$/, '')
    .replace(/\/$/, '');
  const cache = new Map();
  // Everything that has cards, in the order they appear in the row.
  const groups = [...channels, mixers];
  // A channel's "order" places all its cards; each mixer has its own.
  const cards = groups
    .flatMap((c) =>
      c.eras.map((e) => ({ c, e, order: e.order ?? c.order ?? Infinity })),
    )
    .sort((a, b) => a.order - b.order);

  async function episodesOf(show) {
    const cached = cache.get(show.id);
    if (cached && Date.now() - cached.at < EPISODE_TTL) return cached.episodes;
    try {
      const episodes = airedEpisodes(
        await fetchSeries(show.id, cinemeta),
        now(),
      );
      cache.set(show.id, { at: Date.now(), episodes });
      return episodes;
    } catch (err) {
      console.error(`episodes for ${show.name}:`, err.message);
      // A stale list beats dropping the show.
      return cached?.episodes ?? [];
    }
  }

  const load = (shows) =>
    mapLimit(shows, 8, async (s) => ({ ...s, episodes: await episodesOf(s) }));

  async function metaFor(channel, era, baseUrl) {
    const loaded = await load(era.shows ?? channel.shows.filter(inEra(era)));
    const seed = `${channel.id}:${era.id}:${broadcastDay(now())}`;
    const videos = buildLineup(loaded, seed).map(({ show, episode }, i) => ({
      id: `tv:${channel.id}:${era.id}:${show.id}:${episode.season}:${episode.episode}`,
      title: `${show.name} S${episode.season}E${episode.episode}${episode.name ? ` - ${episode.name}` : ''}`,
      thumbnail: episode.thumbnail,
      overview: episode.overview,
      season: 1,
      episode: i + 1,
      // Synthetic dates: Stremio needs them in the past to autoplay.
      released: new Date(Date.UTC(2000, 0, 1, 0, 0, i)).toISOString(),
    }));
    if (videos.length === 0) throw new Error('no episodes available');
    return { ...previewOf(channel, era, baseUrl), videos };
  }

  const server = createServer(async (req, res) => {
    const send = (status, body, maxAge = 900) => {
      res.writeHead(status, {
        'Content-Type': 'application/json',
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Headers': '*',
        // Keep clients from holding on to yesterday's lineup.
        'Cache-Control': `max-age=${maxAge}`,
      });
      res.end(JSON.stringify(body));
    };

    try {
      const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
      console.log(new Date().toISOString(), path);
      // Poster links must point back at whichever address the client used.
      const baseUrl = `${req.headers['x-forwarded-proto'] ?? 'http'}://${req.headers.host}`;
      if (path === '/manifest.json') return send(200, manifestFor(), 60);

      const image = path.match(/^\/posters\/([a-z0-9-]+)\/([a-z0-9-]+\.png)$/);
      if (image) {
        const png = await readFile(
          new URL(
            `./channels/${image[1]}/posters/${image[2]}`,
            import.meta.url,
          ),
        ).catch(() => null);
        if (!png) return send(404, { error: 'not found' });
        res.writeHead(200, {
          'Content-Type': 'image/png',
          'Cache-Control': 'max-age=86400',
        });
        return res.end(png);
      }

      if (path === '/catalog/series/tv-all.json') {
        // Short, so a reordered or renamed card shows up quickly.
        const metas = cards.map(({ c, e }) => previewOf(c, e, baseUrl));
        return send(200, { metas }, 60);
      }

      const meta = path.match(
        /^\/meta\/series\/tv:([a-z0-9-]+):([a-z0-9-]+)\.json$/,
      );
      const channel = meta && groups.find((c) => c.id === meta[1]);
      const era = channel?.eras.find((e) => e.id === meta[2]);
      if (era) return send(200, { meta: await metaFor(channel, era, baseUrl) });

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
