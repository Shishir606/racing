# Multiplayer racing

A 3D browser racing game for up to 8 friends, using room codes.

```bash
npm install
npm run dev      # play locally at http://localhost:5173
npm test
```

Run the production version locally at http://localhost:3000:

```bash
npm run build
npm start
```

## Deploy

One Node server hosts both the game and the race rooms. `render.yaml` sets it up on
[Render](https://render.com): choose **New > Blueprint**, pick this repository and apply.
Later pushes to the main branch redeploy automatically.

Rooms live in memory, so run exactly one instance. A redeploy or restart ends any race in progress.
