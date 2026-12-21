// Builds or refreshes channels/<folder>/<id>.csv from the channel's Wikipedia programme list.
// Usage: node scripts/build-channel.mjs disney-channel
// Your "include" and "year" edits, extra columns, and rows you add by hand, are kept.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { channelFiles } from '../channels.mjs';
import { parseCsv, toCsv } from '../csv.mjs';
import { airedEpisodes, fetchSeries, mapLimit, CINEMETA } from '../cinemeta.mjs';

const COLUMNS = ['include', 'name', 'year', 'category', 'episodes', 'imdb_id', 'imdb_name', 'match'];
const SKIP = /upcoming|in development|programming blocks|movies|see also|notes|references/i;

const id = process.argv[2];
if (!id) throw new Error('Usage: node scripts/build-channel.mjs <channel-id>');
const files = channelFiles().find((c) => c.id === id);
if (!files) throw new Error(`No ${id}.json in any folder under channels/`);
const channel = JSON.parse(readFileSync(files.json, 'utf8'));
if (!channel.wikipedia) throw new Error(`${id}.json has no "wikipedia" article; edit its CSV by hand`);
const csvUrl = files.csv;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getJson(url) {
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(url, {
      headers: { 'User-Agent': 'stremio-channel-builder/0.1' },
      signal: AbortSignal.timeout(30_000),
    });
    if (res.ok) return res.json();
    if (attempt === 6) throw new Error(`${res.status} from ${new URL(url).host}`);
    // Wait as long as a rate-limited server asks us to.
    await sleep((Number(res.headers.get('retry-after')) || attempt * 10) * 1000);
  }
}

const api = (host, params) =>
  getJson(`https://${host}/w/api.php?${new URLSearchParams({ format: 'json', formatversion: '2', ...params })}`);

function tableRows(wikitext) {
  const headings = [];
  const rows = [];
  for (const chunk of wikitext.split(/^(?==)|^\|-.*$/m)) {
    const heading = chunk.match(/^(=+)\s*(.*?)\s*=+\s*$/m);
    if (heading) {
      headings.length = heading[1].length - 2;
      headings.push(heading[2].replace(/\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, '$1'));
    }
    const category = headings.filter(Boolean).join(' > ');
    if (!category || SKIP.test(category)) continue;
    const text = chunk.replace(/<ref[^>]*\/>|<ref[\s\S]*?<\/ref>|<!--[\s\S]*?-->/g, '');
    const title = text.match(/^[|!][^\n]*?''(.+?)''(?!')/m);
    if (!title) continue;
    const link = title[1].match(/\[\[([^\]|]+)(?:\|([^\]]*))?\]\]/);
    const name = (link ? (link[2] ?? link[1]) : title[1]).replace(/\{\{[^}]*\}\}|<[^>]*>|''/g, '').trim();
    const rest = text.slice(title.index + title[0].length);
    const year = rest.match(/\b(19[5-9]\d|20[0-3]\d)\b/)?.[1];
    if (name && year) {
      // A link to a section of another article is not an article about this show.
      rows.push({ name, year, category, article: link && !link[1].includes('#') ? link[1].trim() : null });
    }
  }
  return rows;
}

const chunks = (list, n) => Array.from({ length: Math.ceil(list.length / n) }, (_, i) => list.slice(i * n, i * n + n));

async function imdbIdsFor(articles) {
  const itemOf = new Map();
  for (const batch of chunks(articles, 50)) {
    await sleep(2000);
    const { query } = await api('en.wikipedia.org', {
      action: 'query', prop: 'pageprops', ppprop: 'wikibase_item', redirects: '1', titles: batch.join('|'),
    });
    const renamed = new Map([...(query.normalized ?? []), ...(query.redirects ?? [])].map((r) => [r.from, r.to]));
    const pages = new Map(query.pages.map((p) => [p.title, p.pageprops?.wikibase_item]));
    for (const article of batch) {
      let title = article;
      for (let hop = 0; hop < 3 && renamed.has(title); hop++) title = renamed.get(title);
      if (pages.get(title)) itemOf.set(article, pages.get(title));
    }
  }
  const imdbOf = new Map();
  for (const batch of chunks([...new Set(itemOf.values())], 50)) {
    const { entities } = await api('www.wikidata.org', { action: 'wbgetentities', props: 'claims', ids: batch.join('|') });
    await sleep(5000);
    for (const [item, entity] of Object.entries(entities)) {
      const value = entity.claims?.P345?.[0]?.mainsnak?.datavalue?.value;
      if (/^tt\d+$/.test(value)) imdbOf.set(item, value);
    }
  }
  return new Map([...itemOf].map(([article, item]) => [article, imdbOf.get(item)]));
}

const plain = (s) => s.toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]/g, '');

// Fallback for shows without an article: exact title and a nearby start year.
async function searchByName({ name, year }) {
  const { metas = [] } = await getJson(`${CINEMETA}/catalog/series/top/search=${encodeURIComponent(name)}.json`);
  const hit = metas.find((m) => plain(m.name) === plain(name) && Math.abs(parseInt(m.releaseInfo, 10) - year) <= 2);
  return hit?.imdb_id ?? hit?.id;
}

const page = await api('en.wikipedia.org', { action: 'parse', page: channel.wikipedia, prop: 'wikitext', redirects: '1' });
const rows = tableRows(page.parse.wikitext);
const byArticle = await imdbIdsFor([...new Set(rows.map((r) => r.article).filter(Boolean))]);

const unmatched = [];
const found = await mapLimit(rows, 6, async (row) => {
  try {
    let imdbId = byArticle.get(row.article);
    const match = imdbId ? 'wikidata' : 'title-search';
    imdbId ??= await searchByName(row);
    const meta = imdbId?.startsWith('tt') ? await fetchSeries(imdbId) : null;
    const episodes = airedEpisodes(meta).length;
    if (episodes > 0) return { ...row, include: 'yes', episodes, imdb_id: imdbId, imdb_name: meta.name, match };
    unmatched.push(`${row.name} (${row.year}): ${imdbId ? 'no episode data' : 'no IMDb match'}`);
  } catch (err) {
    unmatched.push(`${row.name} (${row.year}): lookup failed, ${err.message}`);
  }
  return null;
});

const shows = new Map();
for (const show of found.filter(Boolean)) if (!shows.has(show.imdb_id)) shows.set(show.imdb_id, show);

const previous = existsSync(csvUrl) ? parseCsv(readFileSync(csvUrl, 'utf8')) : [];
for (const old of previous) {
  const fresh = shows.get(old.imdb_id);
  // Spread keeps columns added by hand, such as notes.
  if (fresh) Object.assign(fresh, { ...old, ...fresh, include: old.include, year: old.year });
  else shows.set(old.imdb_id, old);
}

const sorted = [...shows.values()].sort((a, b) => a.year - b.year || a.name.localeCompare(b.name));
const columns = [...new Set([...COLUMNS, ...previous.flatMap(Object.keys)])];
writeFileSync(csvUrl, toCsv(columns, sorted));
console.log(`${rows.length} table rows, ${sorted.length} shows written, ${unmatched.length} skipped`);
console.log(unmatched.sort().join('\n'));
