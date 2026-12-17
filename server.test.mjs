import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createAddon } from './server.mjs';
import { broadcastDay, buildLineup } from './lineup.mjs';

const listen = (server) =>
  new Promise((done) => server.listen(0, '127.0.0.1', () => done(`http://127.0.0.1:${server.address().port}`)));

const json = (res, body) => res.end(JSON.stringify(body));

async function start(t, streamNames = ['video']) {
  const asked = [];
  const fake = createServer((req, res) => {
    if (req.url.startsWith('/meta/')) {
      const videos = [0, 1, 2].flatMap((season) =>
        Array.from({ length: 10 }, (_, i) => ({ season, episode: i + 1, name: 'x', released: '2005-01-01' })));
      videos.push({ season: 3, episode: 1, released: '2999-01-01' });
      return json(res, { meta: { videos } });
    }
    asked.push(req.url);
    json(res, {
      streams: [
        { name: 'stats', externalUrl: 'https://example.invalid' },
        ...streamNames.map((name) => ({ name, url: 'https://example.invalid/v', behaviorHints: { notWebReady: true } })),
      ],
    });
  });
  const upstream = await listen(fake);
  const addon = createAddon(`${upstream}/manifest.json`, { cinemeta: upstream });
  const base = await listen(addon);
  t.after(() => { fake.close(); addon.close(); });
  return { asked, get: async (path) => (await fetch(base + path)).json() };
}

test('each channel only holds aired, regular episodes from its year range', async (t) => {
  const { get } = await start(t);
  const { metas } = await get('/catalog/series/party-channels.json');
  assert.equal(metas.length, 4);

  const { meta } = await get('/meta/series/party%3Adisney-2003-2007.json');
  assert.equal(meta.videos.length, 100);
  assert.equal(new Set(meta.videos.map((v) => v.id)).size, 100);
  for (const { id } of meta.videos) assert.match(id, /^party:disney-2003-2007:tt\d+:[12]:\d+$/);
  const shows = new Set(meta.videos.map((v) => v.id.split(':')[2]));
  assert.ok(shows.has('tt0300865') && !shows.has('tt0273366'));
});

test('a video id is proxied to its episode with the shared bingeGroup', async (t) => {
  const { asked, get } = await start(t);
  const { streams } = await get('/stream/series/party%3Adisney-all%3Att0300865%3A1%3A4.json');
  assert.deepEqual(streams.map((s) => s.behaviorHints), [{ notWebReady: true, bingeGroup: 'party-channel' }]);
  assert.deepEqual(asked, ['/stream/series/tt0300865:1:4.json']);
});

test('streams are ordered 720p, 1080p, SD, higher, then uncached', async (t) => {
  const { get } = await start(t, ['F 2160p', 'A 1080p', 'B ⏳ 720p', 'C 480p', 'D 720p', 'E']);
  const { streams } = await get('/stream/series/party%3Adisney-all%3Att0300865%3A1%3A1.json');
  assert.deepEqual(streams.map((s) => s.name), ['D 720p', 'A 1080p', 'C 480p', 'E', 'F 2160p', 'B ⏳ 720p']);
});

test('lineup is stable per seed and never repeats a show back to back', () => {
  const shows = ['a', 'b', 'c'].map((id) => ({ id, episodes: Array.from({ length: 50 }, (_, i) => i) }));
  const first = buildLineup(shows, 'ch:2026-12-17');
  assert.deepEqual(buildLineup(shows, 'ch:2026-12-17'), first);
  assert.notDeepEqual(buildLineup(shows, 'ch:2026-12-18'), first);
  first.slice(1).forEach((item, i) => assert.notEqual(item.show.id, first[i].show.id));
});

test('the broadcast day turns over at 4am', () => {
  assert.equal(broadcastDay(new Date(2026, 11, 18, 3, 59)), '2026-12-17');
  assert.equal(broadcastDay(new Date(2026, 11, 18, 4, 0)), '2026-12-18');
});
