# stremio-party

Live-TV style channels for Stremio. Currently Disney Channel shows.

Each channel is a lineup of up to 100 random episodes, reshuffled daily at 4am.
Edit `shows.json` to add or remove shows; channels and their year ranges are in
`server.mjs`. Episode lists come from Cinemeta.

Deploy `server.mjs`, `lineup.mjs` and `shows.json` together.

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
