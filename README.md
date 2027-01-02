# Multiplayer racing

A 3D browser racing game for up to 8 friends, using room codes.

**Play it at [multiplayer-racing.onrender.com](https://multiplayer-racing.onrender.com).**
The first visit after a quiet spell can take up to a minute while the free server wakes up.

The host picks from five maps: Green Hills, Red Canyon, Frost Peak, Neon City and Eifel Grand Prix,
a real 5.1 km circuit raced over two laps instead of three.

```bash
npm install
npm run dev      # play locally at http://localhost:5173
npm test
```

Before a race and during practice, drag to look around the car and scroll or pinch to move closer.
Press C or **Reset view** to go back behind it.

Phones work too, with on-screen steering and pedals. To try one on the same Wi-Fi, run
`npm run dev -- --host` and open the "Network" address it prints.

Run the production version locally at http://localhost:3000:

```bash
npm run build
npm start
```

## Add a map

Add an id to `MAP_IDS` in `shared/protocol.ts`, its laps and time limits to `RULES` in `server/race.ts`,
and describe its track and look in `src/maps.ts`.
`npm test` checks that the track is wide enough, doesn't touch itself and can be driven.

## The Eifel circuit

The map follows the layout of the Nürburgring's Grand Prix circuit, with its real hills. Its grandstands stand
where the real ones do. The pits, barriers, run-off areas and sponsors are the game's own, and the tightest bend is eased open to fit them. `src/eifel.ts` is made by running `node tools/buildEifel.ts`, from:

- the layout, © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright). `src/eifel.ts` is available under the same licence, the [ODbL](https://opendatacommons.org/licenses/odbl/)
- the heights, © GeoBasis-DE / LVermGeoRP 2025, [dl-de/by-2-0](https://www.govdata.de/dl-de/by-2-0), www.lvermgeo.rlp.de [data edited]

Please keep these credits and the ones in the menu. The game is not affiliated with or endorsed by the circuit's owner.

## The car

The car is based on ["FREE 1975 Porsche 911 (930) Turbo"](https://sketchfab.com/3d-models/free-1975-porsche-911-930-turbo-8568d9d14a994b9cae59499f0dbed21e)
by [Lionsharp Studios](https://sketchfab.com/lionsharp), licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
It was modified for this game: badges and lettering removed, parts simplified and recoloured. Please keep this credit and the one in the menu.
The game is not affiliated with or endorsed by Porsche AG.

`src/assets/car.glb` is made from the original download by `tools/buildCar.ts`, which explains how to run it.

## The engine sound

The engine is made from recordings of real 911s, all from Freesound:

- [porsche001](https://freesound.org/people/djbono/sounds/18773/) and [porsche002](https://freesound.org/people/djbono/sounds/18774/)
  by djbono, a 1989 911 Turbo, licensed under [Sampling Plus 1.0](https://creativecommons.org/licenses/sampling+/1.0/).
  Please keep this credit and the one in the menu. The licence doesn't allow using the sound to advertise anything else.
- [Porsche.MP3](https://freesound.org/people/mmplisskin/sounds/90404/) by mmplisskin, used for the idle, which is in the public domain (CC0).

`src/assets/engine.pcm` is made from them by `tools/buildEngine.ts`, which explains how to run it.
Tyres, wind and crashes are synthesised in the browser.

## Deploy

One Node server hosts both the game and the race rooms. `render.yaml` sets it up on
[Render](https://render.com): choose **New > Blueprint**, pick this repository and apply.
Later pushes to the main branch redeploy automatically.

Rooms live in memory, so run exactly one instance. A redeploy or restart ends any race in progress.
