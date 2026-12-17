# Jumpster

Jumpster is a localhost app for inspecting near-surface wind and Column Max Velocity Fluctuations (u′). Use the wind arrows to inspect possible recirculation manually.

For Apache deployment with Docker, see [DEPLOYMENT.md](DEPLOYMENT.md). The base container supports the app, imported grids, and saved runs; live WindNinja runs require a deployment-specific image with a compatible WindNinja/OpenFOAM installation.

## Run on Ubuntu

Install Node.js 22 or later and npm, then run:

```bash
cd /home/natalie/src/jumper
npm ci
npm start
```

Open **http://127.0.0.1:8080** in a WebGL-capable browser. For another port, start with `PORT=8081 npm start`. The server binds to loopback. Saved and imported grids require only the local server after dependency installation.

Enter a **Simulation name**, choose a **Forecast length** of 1–24 hours (12 by default), and enter coordinates or use **Pick on map**. Select **Run live forecast** to start. The default area is 5 × 5 miles. The initial center is in Idaho. Examples for the same point:

| Coordinate format | Latitude | Longitude |
| --- | --- | --- |
| Degrees and decimal minutes | 45° 56.400′ N | 114° 22.800′ W |
| Decimal degrees | 45.94 | -114.38 |
| Degrees, minutes and seconds | 45° 56′ 24″ N | 114° 22′ 48″ W |

Each run opens on its earliest frame. Step hour by hour or tap a time. Forecast labels default to the time zone at the simulation center, including daylight saving time. Use **Display time zone** to override it for the timeline and WindNinja simulation times. Saved and imported timestamps use UTC. Tap a cell to inspect speed, direction **from** true north, and u′. Tap **Peak wind** or **Peak u′** to locate the strongest cell in that hour. Arrows point **downwind**, with longer arrows for faster flow. Their colors use WindNinja’s default KMZ palette and five equal speed ranges from zero to the current hour’s maximum. Wind speed and u′ are in mph. The u′ overlay uses the smokejumper KMZ ramp in WindNinja’s `specificVals` mode, with blue at 0 mph, green at 2, yellow at 3, and red at 5 and above. The ramp stays fixed across forecast hours.

Completed live simulations save automatically in `.jumpster-runs/`. Select an entry under **Previous simulations** to load or delete it. **Export run** downloads the displayed grid and all times as JSON. **Open run** reopens that file or imports a precomputed grid. Use **Grid only** when offline. **3D terrain** tilts the camera to 55° and drapes the overlays over online elevation tiles. Use **Relief** to adjust vertical exaggeration from 0.5× to 3×. Press **3D terrain** again for a flat view. **Zoom to simulation** returns the map to the current run’s extent. [Mapzen elevation tiles](https://registry.opendata.aws/terrain-tiles/) Topographic tiles, satellite imagery, and current wildfire perimeters need Internet access and are separate from the saved run. The perimeter layer queries the visible map area as you pan and zoom. Its status reports the number of NIFC wildfire perimeters in view. [USGS Topo](https://basemap.nationalmap.gov/arcgis/rest/services/USGSTopo/MapServer), [Esri World Imagery](https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer), [NIFC WFIGS](https://services3.arcgis.com/T4QMspbfLg3qTGWY/arcgis/rest/services/WFIGS_Interagency_Perimeters_Current/FeatureServer/0)

**MODIS hotspots** (orange) and **VIIRS hotspots** (magenta) are independent overlays from NASA FIRMS for the last 24 hours. They show satellite thermal detections. At broad zoom levels the app may display a subset and reports the number shown. The server caches downloads for five minutes. [NASA FIRMS Active Fire Data](https://firms.modaps.eosdis.nasa.gov/content/active_fire/)

**Model winds (10 m AGL)** are off by default. The purple arrows show the exact forecast WindNinja downloaded for the selected hour, on its native model grid. Coverage can extend beyond the simulation extent. New runs keep these winds in the run library and JSON exports for offline use. Older runs may show the layer as unavailable.

**Particle flow** traces the displayed horizontal wind field at the selected forecast hour and height. You can view it with the arrows or turn the arrows off. Zoom in to see more tracers. The trails use the same speed colors and mph legend as the vectors. The animation runs at an accelerated rate and restarts its particles after short trails.

## Explore winds above ground

New live runs save WindNinja’s binary VTK wind volume and projection for each available hour alongside the surface grid. Select a forecast hour and set **Wind height (ft AGL)** to redraw the vectors at that height. The default 20 ft view uses the original WindNinja surface output. The u′ overlay remains the column maximum.

Select **Draw transect**, then click two points inside the simulation extent. The vertical profile colors horizontal wind speed by distance and height above the local terrain. Arrows show along-transect and vertical wind. A dot or cross marks left or right crosswind when facing the end of the transect. The 3D terrain view shows the same color field and arrows as a vertical curtain, with an independent **Show curtain in 3D** toggle enabled for each new transect. Set **Profile top** to change the plotted height range. Gray cells indicate missing coverage. Jumpster samples the nearest horizontal mesh column and interpolates the wind components vertically. It leaves cells above the sampled volume blank.

The local run library retains the VTK data for reopening and removes it when you delete the simulation. VTK files add disk usage for every saved hour. Older runs and standalone JSON exports can display their surface winds. Creating a new live run provides the volume needed for alternate heights and transects.

## Import format

Use a JSON document following this example:

```json
{
  "version": 1,
  "source": "WindNinja · HRRR CONUS 3 km",
  "synthetic": false,
  "heightFt": 20,
  "primeTopFt": 1500,
  "units": "mph",
  "bounds": [-114.432, 45.904, -114.328, 45.976],
  "cols": 2,
  "rows": 2,
  "frames": [
    {
      "time": "2026-07-15T15:00:00Z",
      "cells": [[14.2, 264, 1.8], [20.4, 280, 3.7], null, [8.3, 85, 5.4]]
    }
  ]
}
```

- Bounds describe cell edges as `[west, south, east, north]` in WGS84 decimal degrees. Use a regular, north-up grid that stays inside Web Mercator and avoids crossing the antimeridian.
- Each frame has exactly `rows × cols` cells, listed west to east across each row, starting with the northernmost row. Each populated cell is `[meanWindMph, meteorologicalDirectionFromDegreesTrue, columnMaxUprimeMph]`. Use `null` for an entirely missing cell or for just the u′ value when wind data is available. Direction is in `[0, 360)`.
- Set `source` to the actual model or data source. Set `synthetic` to `true` for generated sample data. The optional `primeTopFt` records the top of the above-ground column used to compute u′. The JSON key retains its original spelling for compatibility with saved files. The 20 ft height applies to mean wind.
- Supply 1–48 frames in increasing UTC order. Each dimension can be at most 512 cells, with up to 3 million total cells across frames and a 160 MB file limit.

## Experimental live workflow

**Run live forecast** requires a WindNinja/OpenFOAM build with the momentum solver, NOMADS forecast support, numeric column-max turbulence GeoTIFF output, GDAL command-line tools (`gdalwarp`, `gdal_translate`, and `gdaltransform`), and network access to forecast and elevation services. Reading native model winds also requires Python 3 with the GDAL bindings and the ecCodes `grib_get` command (`python3-gdal` and `libeccodes-tools` on Ubuntu). If needed, point Jumpster to a built CLI:

```bash
WINDNINJA_CLI=/absolute/path/to/WindNinja_cli npm start
```

Start from the environment in which that build already works, including its OpenFOAM environment and `WINDNINJA_DATA` path if required. The adapter requests terrain for the selected bounds and asks WindNinja for the requested number of upcoming whole hours from HRRR CONUS. It tries NOMADS RAP CONUS if HRRR cannot produce a complete run before the shared run deadline. Requests above 12 hours use the extended products and depend on forecast availability. Fine-mesh runtime grows with forecast length. Jumpster allows at least 19 minutes and extends the deadline for longer runs. The solver uses WindNinja’s fine mesh preset, brush vegetation, and up to 12 threads, capped by the system’s available parallelism. It requests 20 ft mean wind and sets `WRITE_TURBULENCE=TRUE` with a 1,500 ft column top, matching the local branch’s default column height. It generates structured VTK wind volumes and uses geographic wind ASCII grids (`_vel-4326.asc` and `_ang-4326.asc`) and the raw numeric `__colMax_*ColHeightAGL.tif` that the KMZ writer retains. Jumpster plots a vector for each non-calm cell in WindNinja’s geographic wind export at mesh resolution. GDAL aligns only u′ to that grid. The completed run displays the model that actually supplied the data. The **WindNinja output** panel shows recent solver messages, elapsed time, and the progress of aligning each hourly grid. Use **Cancel simulation** to stop the active run and keep the last displayed forecast. The terminal also gives diagnostics on failure.

The local WindNinja branch’s OpenFOAM 11 probe reader puts turbulent kinetic energy into the column-max grid. WindNinja then applies a velocity conversion to those values on export. Jumpster reverses that scaling and computes `u′ = √(2k/3)` in mph. It selects this interpretation when `WM_PROJECT_VERSION=11`. Set `JUMPSTER_UPRIME_EXPORT=uprime` for a patched build whose TIFF already contains u′ in mph, or `JUMPSTER_UPRIME_EXPORT=scaled-k` for the affected build launched through a wrapper that sets OpenFOAM variables internally. Imported JSON should already contain u′ in mph. Rerun earlier live results from the affected build to refresh the saved values.

A two-hour HRRR run using the fine preset completed in 4 minutes 54 seconds on this Ubuntu machine. For the default Idaho area, WindNinja produced 31 m output. Longer fine-mesh runs can exceed the 20-minute target.

With the previous 120 m mesh setting, the local branch completed a 12-hour HRRR run for the default Idaho area in 2 minutes 23 seconds on this Ubuntu machine. Its result was reopened in Chrome. With an injected HRRR failure, the live RAP fallback completed the same 12-hour window in 2 minutes 19 seconds. Both models had data in 8,971 of 9,216 cells per hour, with missing cells near the domain edges. Additional sites, forecast cycles, and machines still need validation, including coverage at the edges and timings for the intended deployment.

Run `npm test` for the grid and coordinate checks.
