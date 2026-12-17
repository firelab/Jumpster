# Jumpster tech stack

- **Frontend** — Plain HTML, CSS, and browser JavaScript modules power the responsive interface, coordinate entry, and hourly forecast controls. An offline coordinate lookup and the browser’s Intl API display times in the simulation center’s time zone.
- **Mapping** — MapLibre GL JS 6 renders the wind vectors, canvas-generated u′ raster, and fire perimeter overlays. USGS Topo and Esri World Imagery provide basemaps, Mapzen elevation tiles provide 3D terrain, and NIFC WFIGS supplies current wildfire perimeters.
- **Local server** — Node.js 22+ serves the app on localhost and exposes the live forecast endpoint through its built-in HTTP module. npm manages dependencies, and `node --test` runs the automated tests.
- **Live simulation** — WindNinja’s OpenFOAM momentum solver uses NOAA NOMADS HRRR forecasts with RAP as the fallback. GDAL command-line tools align the column-maximum velocity fluctuation raster to the native geographic wind grid.
- **Offline runs** — The local server stores completed runs on disk. The browser handles JSON import and export. Saved grids reopen with the local server running, without Internet access.
- **Deployment** — Docker Compose packages Node.js and the GDAL/ecCodes support tools. A persistent named volume stores saved runs. Apache can reverse proxy the container while terminating TLS. WindNinja/OpenFOAM remains a site-specific image integration; see `DEPLOYMENT.md`.
