import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { createAddon } from './server.mjs';
import { broadcastDay, buildLineup } from './lineup.mjs';
import { inEra, loadChannels, loadMixers } from './channels.mjs';
import { parseCsv, toCsv } from './csv.mjs';

const listen = (server) =>
  new Promise((done) =>
    server.listen(0, '127.0.0.1', () =>
      done(`http://127.0.0.1:${server.address().port}`),
    ),
  );

const json = (res, body) => res.end(JSON.stringify(body));

const channels = [
  {
    id: 'test-tv',
    folder: 'disney-channel',
    name: 'Test TV',
    eras: [
      {
        id: 'mix',
        label: 'Mix',
        from: 1996,
        to: 2017,
        poster: 'disney-channel-mix.png',
      },
      {
        id: '2003-2007',
        label: '2003-2007',
        from: 2003,
        to: 2007,
        poster: 'disney-channel-2003-2007.png',
      },
    ],
    shows: [
      [1, 2001],
      [2, 2003],
      [3, 2005],
      [4, 2019],
    ].map(([n, year]) => ({ id: `tt000000${n}`, name: `Show ${n}`, year })),
  },
];

async function start(t, streamNames = ['video']) {
  const asked = [];
  const fake = createServer((req, res) => {
    if (req.url.startsWith('/meta/')) {
      const videos = [0, 1, 2].flatMap((season) =>
        Array.from({ length: 10 }, (_, i) => ({
          season,
          episode: i + 1,
          name: 'x',
          released: '2005-01-01',
        })),
      );
      videos.push({ season: 3, episode: 1, released: '2999-01-01' });
      return json(res, { meta: { videos } });
    }
    asked.push(req.url);
    json(res, {
      streams: [
        { name: 'stats', externalUrl: 'https://example.invalid' },
        ...streamNames.map((name) => ({
          name,
          url: 'https://example.invalid/v',
          behaviorHints: { notWebReady: true },
        })),
      ],
    });
  });
  const upstream = await listen(fake);
  const addon = createAddon(`${upstream}/manifest.json`, {
    cinemeta: upstream,
    channels,
  });
  const base = await listen(addon);
  t.after(() => {
    fake.close();
    addon.close();
  });
  return {
    asked,
    base,
    get: async (path) => (await fetch(base + path)).json(),
  };
}

test('one catalog row holds every channel era, then the mixers', async (t) => {
  const { get, base } = await start(t);
  const manifest = await get('/manifest.json');
  assert.deepEqual(manifest.catalogs, [
    { type: 'series', id: 'tv-all', name: 'Stremio TV' },
  ]);
  const { metas } = await get('/catalog/series/tv-all.json');
  assert.deepEqual(
    metas.map((m) => m.name),
    [
      // Mixers have an "order" and the test channel has none.
      'Everything',
      'Big Kids',
      'All Jr.',
      'Test TV: Mix',
      'Test TV: 2003-2007',
    ],
  );

  const poster = await fetch(metas[0].poster);
  assert.ok(metas[0].poster.startsWith(base));
  assert.equal(poster.headers.get('content-type'), 'image/png');

  const showsIn = async (era) => {
    const { meta } = await get(`/meta/series/tv%3Atest-tv%3A${era}.json`);
    assert.ok(meta.videos.every((v) => v.season === 1));
    assert.equal(
      new Set(meta.videos.map((v) => v.id)).size,
      meta.videos.length,
    );
    return {
      count: meta.videos.length,
      shows: [...new Set(meta.videos.map((v) => v.id.split(':')[3]))].sort(),
    };
  };
  // A mixer takes every year. The test channel is not a Jr. channel.
  const { meta } = await get('/meta/series/tv%3Amixers%3Amain.json');
  assert.equal(meta.videos.length, 80);

  // Specials and unaired episodes are left out: 2 seasons of 10 for each show.
  assert.deepEqual(await showsIn('mix'), {
    count: 60,
    shows: ['tt0000001', 'tt0000002', 'tt0000003'],
  });
  assert.deepEqual(await showsIn('2003-2007'), {
    count: 40,
    shows: ['tt0000002', 'tt0000003'],
  });
});

test('a video id is proxied to its episode with the shared bingeGroup', async (t) => {
  const { asked, get } = await start(t);
  const { streams } = await get(
    '/stream/series/tv%3Atest-tv%3A2003-2007%3Att0300865%3A1%3A4.json',
  );
  assert.deepEqual(
    streams.map((s) => s.behaviorHints),
    [{ notWebReady: true, bingeGroup: 'tv-channel' }],
  );
  assert.deepEqual(asked, ['/stream/series/tt0300865:1:4.json']);
});

test('streams are ordered 720p, 1080p, SD, higher, then uncached', async (t) => {
  const { get } = await start(t, [
    'F 2160p',
    'A 1080p',
    'B ⏳ 720p',
    'C 480p',
    'D 720p',
    'E',
  ]);
  const { streams } = await get(
    '/stream/series/tv%3Atest-tv%3Amix%3Att0300865%3A1%3A1.json',
  );
  assert.deepEqual(
    streams.map((s) => s.name),
    ['D 720p', 'A 1080p', 'C 480p', 'E', 'F 2160p', 'B ⏳ 720p'],
  );
});

test('lineup is stable per seed and never repeats a show back to back', () => {
  const shows = ['a', 'b', 'c'].map((id) => ({
    id,
    episodes: Array.from({ length: 50 }, (_, i) => i),
  }));
  const first = buildLineup(shows, 'ch:2026-12-17');
  assert.deepEqual(buildLineup(shows, 'ch:2026-12-17'), first);
  assert.notDeepEqual(buildLineup(shows, 'ch:2026-12-18'), first);
  first
    .slice(1)
    .forEach((item, i) => assert.notEqual(item.show.id, first[i].show.id));
});

test('the broadcast day turns over at 4am', () => {
  assert.equal(broadcastDay(new Date(2026, 11, 18, 3, 59)), '2026-12-17');
  assert.equal(broadcastDay(new Date(2026, 11, 18, 4, 0)), '2026-12-18');
});

test('the CSV reader copes with spreadsheet output and the channel file loads', () => {
  const rows = parseCsv(
    '﻿include,name,year\r\nyes,"Lilo & Stitch, ""The Series""",2003\r\nNO,Other,2004\r\n',
  );
  assert.deepEqual(
    rows.map((r) => r.name),
    ['Lilo & Stitch, "The Series"', 'Other'],
  );
  assert.deepEqual(parseCsv(toCsv(['include', 'name', 'year'], rows)), rows);
  const channels = loadChannels();
  assert.deepEqual(
    channels.map((c) => c.id),
    ['disney-channel', 'disney-channel-jr', 'nickelodeon', 'nickelodeon-jr'],
  );
  const [all, main, jr] = loadMixers(channels).eras;
  const ids = (list) => new Set(list.flatMap((c) => c.shows.map((s) => s.id)));
  assert.equal(all.shows.length, ids(channels).size);
  assert.equal(main.shows.length, ids(channels.filter((c) => !c.jr)).size);
  assert.equal(jr.shows.length, ids(channels.filter((c) => c.jr)).size);
  for (const mixer of [all, main, jr])
    assert.ok(
      existsSync(
        new URL(`./channels/mixers/posters/${mixer.poster}`, import.meta.url),
      ),
    );
  for (const channel of channels) {
    assert.ok(channel.shows.length > 0);
    for (const era of channel.eras)
      assert.ok(
        existsSync(
          new URL(
            `./channels/${channel.folder}/posters/${era.poster}`,
            import.meta.url,
          ),
        ),
      );
  }
  // An era with no years takes every show.
  assert.ok(channels[1].shows.every(inEra(channels[1].eras[0])));
});

test('at 4am every real card gets a new lineup and the row stays the same', async (t) => {
  // Stands in for Cinemeta: every show has 30 aired episodes.
  const fake = createServer((req, res) => {
    const videos = Array.from({ length: 30 }, (_, i) => ({
      season: 1,
      episode: i + 1,
      released: '2005-01-01',
    }));
    json(res, { meta: { videos } });
  });
  const cinemeta = await listen(fake);
  // Local time, like the server's own clock.
  let clock = new Date(2026, 11, 21, 12, 0);
  const addon = createAddon(cinemeta, { cinemeta, now: () => clock });
  const base = await listen(addon);
  t.after(() => {
    fake.close();
    addon.close();
  });

  const snapshot = async () => {
    const res = await fetch(`${base}/catalog/series/tv-all.json`);
    const { metas } = await res.json();
    const lineups = new Map();
    for (const { id, name } of metas) {
      const { meta } = await (await fetch(`${base}/meta/series/${id}.json`)).json();
      assert.ok(meta?.videos.length > 0, `${name} has no lineup`);
      lineups.set(name, meta.videos.map((v) => v.id).join());
    }
    return { metas, lineups };
  };

  const noon = await snapshot();
  clock = new Date(2026, 11, 22, 3, 59, 59);
  const before = await snapshot();
  // Midnight does not change anything.
  assert.deepEqual(before, noon);

  clock = new Date(2026, 11, 22, 4, 0, 0);
  const after = await snapshot();
  assert.deepEqual(after.metas, before.metas);
  for (const [name, lineup] of after.lineups)
    assert.notEqual(lineup, before.lineups.get(name), `${name} did not reshuffle`);
});
