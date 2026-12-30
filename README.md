# Multiplayer racing

A 3D browser racing game for up to 8 friends, using room codes.
The host picks from four maps: Green Hills, Red Canyon, Frost Peak and Neon City.

```bash
npm install
npm run dev      # play locally at http://localhost:5173
npm test
```

Phones work too, with on-screen steering and pedals. To try one on the same Wi-Fi, run
`npm run dev -- --host` and open the "Network" address it prints.

Run the production version locally at http://localhost:3000:

```bash
npm run build
npm start
```

## Add a map

Add an id to `MAP_IDS` in `shared/protocol.ts` and describe its track and look in `src/maps.ts`.
`npm test` checks that the track is wide enough, doesn't touch itself and can be driven.

## Deploy

One Node server hosts both the game and the race rooms. `render.yaml` sets it up on
[Render](https://render.com): choose **New > Blueprint**, pick this repository and apply.
Later pushes to the main branch redeploy automatically.

Rooms live in memory, so run exactly one instance. A redeploy or restart ends any race in progress.
