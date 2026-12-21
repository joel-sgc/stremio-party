# stremio-tv

Live-TV style channels for Stremio. Each TV channel is its own row, with one
card per era (or a single card). Each card is a lineup of up to 100 random episodes, reshuffled
daily at 4am. Eras and their posters are set in the channel's JSON file.

Streams are not hosted here. The addon builds the lineup, and every stream
request is proxied to an upstream AIOStreams instance (Torrentio + a debrid
service + Easynews in the original setup).

## How it works

- **One "Stremio TV" row, one series card per era or mixer.** Stremio cannot name
  seasons (a video only has `season` and `episode` numbers), so each era is its
  own named card with its own poster instead.
- **Video ids carry the content:** `tv:<channel>:<era>:<tt>:<season>:<episode>`.
  Playback never depends on which day's lineup an item came from.
- **Lineup:** a seeded shuffle that turns over at 4am local time. It never
  plays the same show twice in a row (`lineup.mjs`).
- **Episode lists** come from Cinemeta, cached for 12 hours and warmed at
  startup (`cinemeta.mjs`). Specials (season 0) and unaired episodes are
  skipped.
- **Streams** are filtered to ones with a `url` or `infoHash`, then ranked:
  720p, then 1080p, then SD or unlabelled, then above 1080p. Uncached (⏳)
  streams go last.
- **Autoplay** works across the whole lineup because every stream carries the
  same `behaviorHints.bingeGroup`. Confirmed on a Fire Stick.
- No dependencies. Plain Node `http`.

## Choosing shows

Open `channels/disney-channel/disney-channel.csv` and set `include` to `no` for anything you
don't want. Keep the header row, and save as CSV. `year` decides which era a
show lands in, and you can change it. Restart the addon after pulling changes.

## Adding a channel

Each folder under `channels/` holds one or more channels and a `posters/`
directory. A channel is `<id>.json` plus `<id>.csv`; ids must be unique across
folders. Disney Channel and Disney Channel Jr. share `channels/disney-channel/`.

1. Create `channels/<folder>/<id>.json` (copy the Disney Channel one).
   `wikipedia` is the title of the channel's programme list article.
2. Run `node scripts/build-channel.mjs <id>` to create the CSV beside it.
3. Add a poster per era in the folder's `posters/` and name them in the JSON.

An era without `label`, `from` and `to` is one card with every included show, as
in Disney Channel Jr. Its JSON also has no `wikipedia`, so its CSV is edited by
hand.

Running the builder again keeps your `include` and `year` edits and any rows
you added by hand, plus extra columns. It was written against Disney Channel's article, so check
its output for other channels. It finds each show's IMDb id through Wikidata
and falls back to a Cinemeta title search, and it backs off on Wikipedia and
Wikidata rate limits.

The `order` field sets where a channel's cards sit in the row, and `"jr": true`
marks a Jr. channel. The mixer cards at the end of the row are set in
`channels/mixers.json`: everything, all non-Jr. channels, and all Jr. channels.
Mixers take every included show, whatever its year.

## Run

Needs Node 18 or newer.

    AIOSTREAMS_URL='https://.../manifest.json' node server.mjs

`AIOSTREAMS_URL` is the manifest URL you installed in Stremio. It contains
credentials, so keep it out of the code and out of git. Put it in an
environment file that is not committed (`*.env` is already ignored).

Listens on port 7080 (override with `PORT`).

## Install in Stremio

Stremio only accepts addons over HTTPS (plain HTTP works for 127.0.0.1 only),
so put it behind the same HTTPS setup as AIOStreams. Then add
`https://<your-address>/manifest.json` in Stremio on a computer or phone,
signed into the same account as the Fire Stick.

Show lists, channels, mixers and posters update on their own. Stremio keeps its
own copy of the manifest, so after the manifest itself changes (the addon's name,
catalogs or id formats), either reinstall the addon or update it in your account
with `scripts/update-addon.mjs` (Node 20 or newer). Put these in `stremio.env`,
which git ignores:

    ADDON_URL='https://<your-address>/manifest.json'
    STREMIO_EMAIL='you@example.com'
    STREMIO_PASSWORD='...'

Then run it, with `--dry-run` first to check:

    node --env-file=stremio.env scripts/update-addon.mjs

It backs up your whole addon list before changing it, and `--restore <file>` puts
a backup back. If you sign in to Stremio with Facebook or Google, set
`STREMIO_AUTH_KEY` instead of the email and password.

## Hosting notes

The original deployment runs on a Raspberry Pi 4 with NixOS:

- The addon runs as a systemd service from a git clone of this repo. To update:
  pull, then restart the service.
- HTTPS comes from a Tailscale certificate. A reverse proxy on the LAN serves
  it, and the local DNS server answers the Tailscale hostname with the LAN
  address. That way the TV can reach the addon without being on the tailnet.
- Keep secrets (the AIOStreams URL, passwords) in an environment file or a
  secrets manager, never in the repo.
- The Pi booted from a microSD at first and now boots from a USB SSD. Booting
  from USB needs the USB and PCIe drivers in the initrd
  (`boot.initrd.availableKernelModules` with `xhci_pci`, `uas`, `usb_storage`,
  `usbhid`, `pcie_brcmstb`, `reset-raspberrypi`), or it hangs at "Starting
  kernel".
- A marginal power supply or cable makes the Pi log undervoltage warnings. Use
  a proper 5.1V 3A supply with a short, thick cable. Starting the containers
  one after another (with short delays) lowers the boot-time load.

## Status

Done:

- Disney Channel in shows mode: 4 era cards (mix 1996-2017, 1996-2002,
  2003-2007, 2008-2017), 331 candidate shows in the CSV.
- Disney Channel Jr.: one card with all its included shows.
- Nickelodeon: 4 era cards (mix 1991-2019, 1991-1999, 2000-2009, 2010-2019).
- Nick Jr.: one card with the preschool shows.
- Three mixer cards: everything, no Jr., and all Jr.
- Deterministic daily lineups, stream ranking, and a CSV-driven channel
  framework with a builder script.
- Tests for the catalog, proxying, ranking, lineups, the broadcast day and the
  CSV reader (`node --test`).

## Plans

- **Movies mode.** Needs a list of Disney Channel Original Movies, since TMDB
  has no network for movies. Probably a second CSV per channel.
- **Mixed mode.** Shows and movies in one lineup.
- **Filters.** Release-year range per card, plus other filters such as genre or
  rating (TMDB is a likely source).
- **More channels.** Build the CSV for each with `scripts/build-channel.mjs`,
  then write the channel JSON and posters. Check the builder against each
  channel's Wikipedia article.
- **Settings page.** An optional page for choosing eras and filters without
  editing files.
- **Google TV.** Same addon, nothing to change so far. The Fire Stick is the
  only device tested.

## Known issues and open points

- **Posters.** The era posters are built from the channel's own logos, which
  are trademarks. This repo is public, so consider replacing them with original
  artwork or generated text posters.
- **Matching.** Some CSV rows were matched to IMDb ids by title search and may
  be wrong. The `match` column says how each id was found. Review the ones
  that are not exact.
- **Streams depend on upstream.** If AIOStreams or the debrid service is down,
  playback fails even though the lineup still loads.

## Test

    node --test
