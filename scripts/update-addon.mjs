// Updates this addon in your Stremio account through Stremio's API, so you don't
// have to reinstall it by hand after the manifest changes.
//
// Usage: node --env-file=stremio.env scripts/update-addon.mjs [--dry-run]
//        node --env-file=stremio.env scripts/update-addon.mjs --restore <backup.json>
//
// stremio.env needs ADDON_URL (the addon's manifest URL) and either
// STREMIO_AUTH_KEY or STREMIO_EMAIL and STREMIO_PASSWORD.
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const API = 'https://api.strem.io/api';
// The second id is the addon's name before it was renamed.
const OUR_IDS = new Set(['local.stremio-tv', 'local.stremio-party']);

async function call(api, method, body) {
  const res = await fetch(`${api}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(`${method}: Stremio returned ${res.status}`);
  const { result, error } = await res.json();
  if (error || !result) throw new Error(`${method}: ${error?.message ?? 'no result'}`);
  return result;
}

// Puts our addon where its old entry was, or at the end, and leaves every other
// addon as it is.
export function withAddon(addons, transportUrl, manifest) {
  const ours = (a) => a.transportUrl === transportUrl || OUR_IDS.has(a.manifest?.id);
  const at = addons.findIndex(ours);
  const entry = { ...addons[at], transportUrl, manifest };
  if (at === -1) return [...addons, entry];
  return addons.flatMap((a, i) => (i === at ? [entry] : ours(a) ? [] : [a]));
}

export async function main(env, args, api = API) {
  let authKey = env.STREMIO_AUTH_KEY;
  if (!authKey) {
    const { STREMIO_EMAIL: email, STREMIO_PASSWORD: password } = env;
    if (!email || !password) throw new Error('Set STREMIO_AUTH_KEY, or STREMIO_EMAIL and STREMIO_PASSWORD.');
    ({ authKey } = await call(api, 'login', { type: 'Login', email, password }));
  }
  const save = (addons) => call(api, 'addonCollectionSet', { type: 'AddonCollectionSet', authKey, addons });
  const { addons } = await call(api, 'addonCollectionGet', { type: 'AddonCollectionGet', authKey, update: true });
  // Every account has built-in addons, so an empty list means something is wrong.
  if (!addons?.length) throw new Error('Stremio returned no addons; nothing was changed.');

  // The backup holds addon URLs, which can contain credentials.
  const backup = () => {
    const file = `stremio-addons-backup-${Date.now()}.json`;
    writeFileSync(file, JSON.stringify(addons, null, 2), { mode: 0o600 });
    console.log(`Backed up ${addons.length} addons to ${file}`);
  };

  const restore = args.indexOf('--restore');
  if (restore !== -1) {
    const saved = JSON.parse(readFileSync(args[restore + 1], 'utf8'));
    if (!Array.isArray(saved) || saved.length === 0) throw new Error('That file is not an addon backup.');
    backup();
    await save(saved);
    return console.log(`Restored ${saved.length} addons.`);
  }

  const url = env.ADDON_URL;
  if (!url?.endsWith('/manifest.json')) throw new Error('Set ADDON_URL to the addon manifest URL.');
  const res = await fetch(url, { headers: { 'Cache-Control': 'no-cache' }, signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`the addon returned ${res.status}`);
  const manifest = await res.json();
  if (!OUR_IDS.has(manifest.id)) throw new Error('ADDON_URL is not this addon; nothing was changed.');

  const old = addons.find((a) => a.transportUrl === url || OUR_IDS.has(a.manifest?.id));
  console.log(`${old ? `Updating ${old.manifest.version} to` : 'Adding'} ${manifest.version}`);
  if (args.includes('--dry-run')) return console.log('Dry run: nothing was changed.');
  backup();
  await save(withAddon(addons, url, manifest));
  console.log('Done. Close and reopen Stremio on your devices.');
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.env, process.argv.slice(2)).catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
