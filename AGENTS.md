# Repository guide

## Project layout

- `public/` contains the browser app: plain HTML, CSS, and JavaScript modules using MapLibre GL JS.
- `src/server/` contains the Node.js ES module server, live WindNinja adapter, saved-run library, grid/volume helpers, FIRMS hotspot support, and the Python model-wind reader.
- `test/` contains Node's built-in test suite.
- `deploy/`, `Dockerfile`, `compose.yaml`, and `DEPLOYMENT.md` cover Docker and Apache deployment.
- `docs/development/` contains historical development material; it is not loaded by the app.

## Development

- Install dependencies with `npm ci`.
- Start locally with `npm start`; the app listens on `127.0.0.1:8080` by default. `PORT` and `HOST` can override the listener.
- Run the suite with `npm test` (`node --test`).
- Live forecasts require a compatible WindNinja/OpenFOAM installation plus GDAL and forecast access. Do not assume those tools are available in a standard development environment. See `README.md` and `DEPLOYMENT.md` before changing that integration.

## Implementation notes

- Keep browser assets in `public/` and server-only code in `src/server/`. Update `package.json`, tests, and documentation when moving modules.
- `src/server/server.mjs` resolves static assets from the repository root. The default saved-run directory is the root `.jumpster-runs/`; preserve that location when reorganizing code. Docker sets `JUMPSTER_RUNS_DIR` to its persistent volume.
- Preserve existing JSON import/export and saved-run compatibility unless a format migration is intentional and documented.
- Keep the UI responsive across desktop, tablet, and phone layouts. Wind, u′, model-wind, and transect overlays should remain independently inspectable and clearly labeled with units and source.
- Avoid presenting sample or unavailable data as live forecast output. Keep live source and availability visible to users.
- The app is for situational awareness. Do not add automated operational alerts or imply that model output replaces field judgment without an explicit product requirement.

## Before completing changes

- Run `npm test` when changing app behavior or data handling.
- Run `git diff --check` before committing.
- Do not commit `.env`, `node_modules/`, or `.jumpster-runs/` data.
