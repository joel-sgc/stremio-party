# stremio-party

Live-TV style channels for Stremio. Each TV channel is its own row, with one
card per era. Each card is a lineup of up to 100 random episodes, reshuffled
daily at 4am. Eras and their posters are set in `channels/<id>.json`.

## Choosing shows

Open `channels/disney-channel.csv` and set `include` to `no` for anything you
don't want. Keep the header row, and save as CSV. `year` decides which era a
show lands in, and you can change it. Restart the addon after pulling changes.

## Adding a channel

1. Create `channels/<id>.json` (copy the Disney Channel one). `wikipedia` is the
   title of the channel's programme list article.
2. Run `node scripts/build-channel.mjs <id>` to create `channels/<id>.csv`.

Running the builder again keeps your `include` and `year` edits. It was written
against Disney Channel's article, so check its output for other channels.

## Run

Needs Node 18 or newer.

    AIOSTREAMS_URL='https://.../manifest.json' node server.mjs

`AIOSTREAMS_URL` is the manifest URL you installed in Stremio. It contains
credentials, so keep it out of the code and out of git.

Listens on port 7080 (override with `PORT`).

## Install in Stremio

Stremio only accepts addons over HTTPS (plain HTTP works for 127.0.0.1 only),
so put it behind the same HTTPS setup as AIOStreams. Then add
`https://<your-address>/manifest.json` in Stremio on a computer or phone,
signed into the same account as the Fire Stick.

## Test

    node --test
