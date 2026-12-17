import { TransectCurtain, profileArrows, arrowLines } from './transect.js';
import { Map, Marker, NavigationControl, ScaleControl } from '/vendor/maplibre-gl.mjs';
import { FlowTracer } from './flow.js';
import { START, WIND_COLORS, windColor, boundsFor, mercatorGridRows, uprimeColor, parseCoordinate, formatCoordinate, validateRun, validateForecastHours } from './grid.js';

const $ = id => document.getElementById(id);
const collection = features => ({ type: 'FeatureCollection', features });
const topo = 'https://basemap.nationalmap.gov/arcgis/rest/services/USGSTopo/MapServer/tile/{z}/{y}/{x}';
const satellite = 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}';
const fireEndpoint = 'https://services3.arcgis.com/T4QMspbfLg3qTGWY/arcgis/rest/services/WFIGS_Interagency_Perimeters_Current/FeatureServer/0/query';
const bases = { topo: [topo, 'USGS The National Map'], satellite: [satellite, 'Esri, Vantor, Earthstar Geographics and the GIS User Community'] };
const overlayLayers = { fire: ['fire-fill', 'fire-halo', 'fire'], modis: ['modis'], viirs: ['viirs'] };
const defaultOverlayStatus = { fire: 'NIFC · United States', modis: 'NASA FIRMS · Last 24 hours', viirs: 'NASA FIRMS · Last 24 hours' };
const raster = document.createElement('canvas');
let run = null, hour = 0, inspected = null, picking = false, format = 'ddm', base = 'topo';
let overlayRequest, overlayTimer, noticeTimer, ready = false;
let map, marker, flowTracer, curtain;
let peakIndices = [-1, -1];
let textureRows, savedRunId, heightRequest, profileRequest, profileData;
let heightFt = 20, sampledHeight, windCells = null, transect = [], drawingTransect = false;
const inputs = [$('lon'), $('lat')];
let localTimestamp;
let liveToken, logCenter;
let liveLines = [];
const zoneSelect = $('display-zone');
for (const zone of Intl.supportedValuesOf('timeZone')) {
  zoneSelect.add(new Option(zone.replaceAll('_', ' '), zone));
}

function forecastTimeZone([longitude, latitude]) {
  return zoneSelect.value || globalThis.tzlookup(latitude, longitude);
}

function timestampFormatter(timeZone) {
  return new Intl.DateTimeFormat('en-US', {
    year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
    hourCycle: 'h23', timeZoneName: 'short', timeZone
  });
}

function forecastHours() {
  return validateForecastHours($('forecast-hours').valueAsNumber);
}

function setCoordinates(point) {
  inputs.forEach((input, index) => {
    input.value = formatCoordinate(point[index], format, index ? 'lat' : 'lon');
  });
}

function readCoordinates() {
  return inputs.map((input, index) => parseCoordinate(input.value, format, index ? 'lat' : 'lon'));
}

function setPicking(value) {
  if (value && drawingTransect) setTransectDrawing(false);
  picking = value;
  $('pick').setAttribute('aria-pressed', value);
  if (map) map.getCanvas().style.cursor = value ? 'crosshair' : '';
  $('location-status').textContent = value ? 'Tap the map to set the simulation center.' : '';
  if (value && matchMedia('(max-width: 740px)').matches) $('map').scrollIntoView({block: 'center'});
}

function fitRun(duration = 0) {
  if (!ready || !run) return;
  const [w, s, e, n] = run.bounds;
  map.fitBounds([[w, s], [e, n]], { padding: 36, duration, maxZoom: 16, pitch: map.getPitch() });
}

function gridCenter() {
  if (run.center) return run.center;
  const [w, s, e, n] = run.bounds;
  return [(w + e) / 2, (s + n) / 2];
}

function openRun(value, id = null) {
  run = value;
  savedRunId = id;
  heightFt = run.heightFt;
  $('wind-height').value = heightFt;
  clearTransect();
  windCells = null;
  $('save').disabled = false;
  $('fit-run').disabled = !ready;
  $('forecast-step').hidden = false;
  $('simulation-name').value = value.name ?? '';
  if (value.frames.length <= Number($('forecast-hours').max)) $('forecast-hours').value = value.frames.length;
  textureRows = mercatorGridRows(run.bounds[1], run.bounds[3], run.rows);
  inspected = null;
  setPicking(false);
  const center = gridCenter();
  setCoordinates(center);
  const [w, s, e, n] = run.bounds;
  const height = (n - s) * 69.093;
  const width = (e - w) * 69.093 * Math.cos((n + s) * Math.PI / 360);
  document.querySelector('.size').textContent = `${Number(width.toFixed(1))} × ${Number(height.toFixed(1))} mi`;
  $('source').textContent = [value.name, value.source].filter(Boolean).join(' · ');
  $('uprime-height').textContent = value.primeTopFt ?
    `Surface to ${value.primeTopFt.toLocaleString()} ft AGL` : '';
  updateTimeline();
  fitRun();
  selectHour(0);
}

function updateTimeline() {
  const timeZone = forecastTimeZone(gridCenter());
  const localTime = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', timeZone });
  localTimestamp = timestampFormatter(timeZone);
  $('hours').replaceChildren(...run.frames.map((frame, index) => {
    const button = document.createElement('button');
    button.type = 'button';
    const time = new Date(frame.time);
    button.textContent = localTime.format(time);
    button.title = localTimestamp.format(time);
    button.setAttribute('aria-label', `Forecast hour ${index + 1}, ${button.title}`);
    button.addEventListener('click', () => selectHour(index));
    return button;
  }));
}

function selectHour(index) {
  hour = index;
  const time = new Date(run.frames[hour].time);
  $('time-label').textContent = localTimestamp.format(time);
  $('hour-label').textContent = `Hour ${hour + 1} of ${run.frames.length}`;
  $('prev').disabled = hour === 0;
  $('next').disabled = hour === run.frames.length - 1;
  [...$('hours').children].forEach((button, i) => button.setAttribute('aria-pressed', i === hour));
  const active = $('hours').children[hour];
  const track = $('hours').getBoundingClientRect();
  const bounds = active.getBoundingClientRect();
  if (bounds.left < track.left) $('hours').scrollLeft += bounds.left - track.left - 4;
  else if (bounds.right > track.right) $('hours').scrollLeft += bounds.right - track.right + 4;
  windCells = null;
  updateWindSummary();
  drawGrid();
  updateModelWind();
  showReading();
  refreshWindHeight();
  refreshProfile();
}

function updateWindSummary() {
  const surface = run.frames[hour].cells;
  const cells = windCells ?? surface;
  peakIndices = [-1, -1];
  surface.forEach((cell, index) => {
    const wind = cells[index];
    if (wind && (peakIndices[0] < 0 || wind[0] > cells[peakIndices[0]][0])) peakIndices[0] = index;
    if (cell && cell[2] !== null && (peakIndices[1] < 0 || cell[2] > surface[peakIndices[1]][2])) peakIndices[1] = index;
  });
  $('peaks').hidden = peakIndices.every(index => index < 0);
  const maxWind = cells[peakIndices[0]]?.[0] ?? 0;
  const key = $('wind-key');
  updateFlow(cells);
  key.replaceChildren(...WIND_COLORS.map((color, i) => {
    const bin = document.createElement('span');
    bin.style.borderTopColor = color;
    bin.textContent = `${((i + 1) * maxWind / WIND_COLORS.length).toFixed(1)}`;
    bin.title = `Up to ${bin.textContent} mph`;
    return bin;
  }));
  $('wind-height-label').textContent = `${displayedHeight()} ft above ground`;
  $('peak-wind').hidden = peakIndices[0] < 0;
  $('peak-uprime').hidden = peakIndices[1] < 0;
  if (peakIndices[0] >= 0) $('peak-wind').textContent = `Peak wind ${maxWind.toFixed(1)} mph`;
  if (peakIndices[1] >= 0) $('peak-uprime').textContent = `Peak u′ ${surface[peakIndices[1]][2].toFixed(1)} mph`;
}

function updateFlow(cells = windCells ?? run?.frames[hour].cells) {
  const toggle = $('flow-toggle');
  toggle.disabled = !flowTracer || !run;
  const enabled = !toggle.disabled && toggle.checked;
  flowTracer?.setField(enabled ? run : null, enabled ? cells : null);
  updateWindKeyVisibility();
  $('flow-status').textContent = !run ? 'Load a simulation to trace the wind'
    : enabled && $('flow-canvas').hidden ? 'No moving wind samples at this hour'
    : `Horizontal flow at ${displayedHeight()} ft AGL`;
}

function updateWindKeyVisibility() {
  const cells = windCells ?? run?.frames[hour].cells;
  const showSpeed = $('wind-toggle').checked || !$('flow-canvas').hidden;
  $('wind-key').hidden = !showSpeed || !(cells?.[peakIndices[0]]?.[0] > 0);
}

function gridImage(cells) {
  raster.width = run.cols;
  raster.height = textureRows.length;
  const context = raster.getContext('2d');
  const image = context.createImageData(run.cols, raster.height);
  const colors = cells.map(cell => cell && cell[2] !== null ? uprimeColor(cell[2]) : null);
  textureRows.forEach((row, y) => {
    for (let x = 0; x < run.cols; x++) {
      const color = colors[row * run.cols + x];
      if (color) image.data.set(color, (y * run.cols + x) * 4);
    }
  });
  context.putImageData(image, 0, 0);
  return raster.toDataURL();
}

function vectorFeatures(cells) {
  const maxWind = cells[peakIndices[0]]?.[0] ?? 0;
  const [w, s, e, n] = run.bounds;
  const dx = (e - w) / run.cols, dy = (n - s) / run.rows;
  const features = [];
  for (let row = 0; row < run.rows; row++) {
    for (let col = 0; col < run.cols; col++) {
      const cell = cells[row * run.cols + col];
      if (!cell || cell[0] === 0) continue;
      const angle = (cell[1] + 180) * Math.PI / 180;
      const x = w + (col + .5) * dx, y = n - (row + .5) * dy;
      const cosLat = Math.cos(y * Math.PI / 180);
      const length = Math.min(dx * cosLat, dy) * (0.19 + .65 * cell[0] / (cell[0] + 13));
      const offset = ([lon, lat], distance, bearing) => [
        lon + Math.sin(bearing) * distance / cosLat, lat + Math.cos(bearing) * distance
      ];
      const origin = [x, y];
      const tip = offset(origin, length / 2, angle);
      const head = bearing => offset(tip, length * .37, bearing);
      features.push({ type: 'Feature', properties: { speed: cell[0], color: windColor(cell[0], maxWind) },
        geometry: { type: 'MultiLineString', coordinates: [[offset(origin, -length / 2, angle), tip], [head(angle + 2.5), tip, head(angle - 2.5)]] } });
    }
  }
  return collection(features);
}

function updateModelWind() {
  const frame = run?.modelWinds?.[hour];
  const toggle = $('model-wind-toggle');
  const status = $('model-wind-status');
  toggle.disabled = !frame?.points.length || !ready;
  const spacing = frame?.spacingMeters;
  status.textContent = toggle.disabled ? 'Unavailable for this hour'
    : spacing ? `Native grid · ${Number((spacing / 1000).toFixed(1))} km` : 'Native grid';
  if (!ready) return;

  const visible = !toggle.disabled && toggle.checked;
  const features = [];
  if (visible) {
    for (const [lon, lat, speed, from] of frame.points) {
      if (speed === 0) continue;
      const radians = Math.PI / 180;
      const angle = (from + 180) * radians;
      const length = (spacing ?? 3000) * (.24 + .55 * speed / (speed + 10));
      const offset = ([x, y], meters, bearing) => [
        x + Math.sin(bearing) * meters / (111195 * Math.cos(lat * radians)),
        y + Math.cos(bearing) * meters / 111195
      ];
      const center = [lon, lat];
      const tip = offset(center, length / 2, angle);
      const head = sign => offset(tip, length * .32, angle + sign * 2.5);
      features.push({ type: 'Feature', properties: {}, geometry: { type: 'MultiLineString',
        coordinates: [[offset(center, -length / 2, angle), tip], [head(-1), tip, head(1)]] } });
    }
  }
  map.getSource('model-wind').setData(collection(features));
  for (const id of ['model-wind-halo', 'model-wind']) {
    map.setLayoutProperty(id, 'visibility', visible ? 'visible' : 'none');
  }
}

function drawGrid() {
  if (!ready || !run) return;
  const [w, s, e, n] = run.bounds;
  const cells = run.frames[hour].cells;
  const image = { url: gridImage(cells), coordinates: [[w, n], [e, n], [e, s], [w, s]] };
  const ring = [[w, n], [e, n], [e, s], [w, s], [w, n]];
  if (map.getSource('uprime')) {
    map.getSource('uprime').updateImage(image);
    map.getSource('wind').setData(vectorFeatures(windCells ?? cells));
    map.getSource('boundary').setData({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: ring } });
    return;
  }
  map.addSource('uprime', { type: 'image', ...image });
  map.addLayer({ id: 'uprime', type: 'raster', source: 'uprime', paint: { 'raster-opacity': .65, 'raster-fade-duration': 0, 'raster-resampling': 'nearest' } });
  map.addSource('boundary', { type: 'geojson', data: { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: ring } } });
  map.addLayer({ id: 'boundary', type: 'line', source: 'boundary', paint: { 'line-color': '#f8fffb', 'line-width': 2, 'line-dasharray': [3, 2] } });
  map.addSource('wind', { type: 'geojson', tolerance: 0, data: vectorFeatures(windCells ?? cells) });
  const width = ['interpolate', ['linear'], ['zoom'], 11, 0.7, 16, 1.7];
  const haloWidth = ['interpolate', ['linear'], ['zoom'], 11, 1.1, 16, 3];
  for (const [id, color, lineWidth] of [['wind-halo', '#ffffff', haloWidth], ['wind', ['get', 'color'], width]]) {
    map.addLayer({ id, type: 'line', source: 'wind', layout: {'line-cap': 'round', 'line-join': 'round'},
      paint: { 'line-color': color, 'line-width': lineWidth, 'line-opacity': .94 } });
  }
  for (const id of ['model-wind-halo', 'model-wind', ...Object.values(overlayLayers).flat(), 'transect-line', 'transect-points', curtain.id]) map.moveLayer(id);
  applyLayers();
}

function showReading() {
  marker?.remove();
  $('point-details').hidden = true;
  $('point-help').hidden = false;
  $('map-reading').hidden = !inspected;
  $('point-help').textContent = 'Tap the grid to inspect local conditions.';
  if (!inspected) return;
  if (ready) {
    marker ??= new Marker({ color: '#174e3b', scale: .72 });
    marker.setLngLat(inspected).addTo(map);
  }
  const [lon, lat] = inspected;
  const [w, s, e, n] = run.bounds;
  const col = Math.floor((lon - w) / (e - w) * run.cols);
  const row = Math.floor((n - lat) / (n - s) * run.rows);
  const inside = col >= 0 && col < run.cols && row >= 0 && row < run.rows;
  const index = row * run.cols + col;
  const surface = inside ? run.frames[hour].cells[index] : null;
  const cell = inside ? (windCells ?? run.frames[hour].cells)[index] : null;
  if (!cell && !surface) {
    const message = inside ? 'No data in this cell.' : 'Outside the result grid.';
    $('point-help').textContent = message;
    $('map-reading').textContent = message;
    return;
  }
  $('point-details').hidden = false;
  $('point-help').hidden = true;
  $('speed').textContent = cell ? `${cell[0].toFixed(1)} mph` : 'Unavailable';
  $('direction').textContent = !cell ? 'Unavailable' : cell[0] < .1 ? 'Calm' : `${Math.round(cell[1]) % 360}°`;
  $('uprime').textContent = surface?.[2] == null ? 'Unavailable' : `${surface[2].toFixed(1)} mph`;
  $('point-coords').textContent = `${formatCoordinate(lat, 'ddm', 'lat')} · ${formatCoordinate(lon, 'ddm', 'lon')}`;
  $('map-reading').textContent = `Wind at ${displayedHeight()} ft AGL ${$('speed').textContent} · From ${$('direction').textContent} · u′ ${$('uprime').textContent}`;
}

function setMapStatus(message) {
  $('map-status').textContent = message;
  $('map-status').hidden = !message;
}

function applyLayers() {
  const showUprime = $('uprime-toggle').checked;
  $('uprime-legend').hidden = !showUprime;
  if (!ready) return;
  const visibility = value => value ? 'visible' : 'none';
  for (const id of Object.keys(bases)) map.setLayoutProperty(id, 'visibility', visibility(base === id));
  if (map.getSource('wind')) {
    map.setLayoutProperty('uprime', 'visibility', visibility(showUprime));
    for (const id of ['wind', 'wind-halo']) map.setLayoutProperty(id, 'visibility', visibility($('wind-toggle').checked));
  }
  for (const [id, layers] of Object.entries(overlayLayers)) {
    for (const layer of layers) map.setLayoutProperty(layer, 'visibility', visibility($(`${id}-toggle`).checked));
  }
}

function queueFireOverlays() {
  clearTimeout(overlayTimer);
  overlayRequest?.abort();
  if (!map?.getSource('fire')) return;
  const active = Object.keys(overlayLayers).filter(id => {
    const enabled = $(`${id}-toggle`).checked;
    $(`${id}-status`).textContent = enabled ? 'Loading…' : defaultOverlayStatus[id];
    if (!enabled) map.getSource(id).setData(collection([]));
    return enabled;
  });
  if (!active.length) return;
  const controller = overlayRequest = new AbortController();
  overlayTimer = setTimeout(() => {
    for (const id of active) loadFireOverlay(id, controller);
  }, 200);
}

async function loadFireOverlay(id, controller) {
  const box = map.getBounds();
  const bounds = [Math.max(-180, box.getWest()), Math.max(-90, box.getSouth()),
    Math.min(180, box.getEast()), Math.min(90, box.getNorth())];
  let url;
  if (id === 'fire') {
    const params = new URLSearchParams({
      f: 'geojson', where: "attr_IncidentTypeCategory = 'WF'", geometryType: 'esriGeometryEnvelope',
      geometry: bounds.join(','), inSR: '4326', outSR: '4326',
      outFields: 'poly_IncidentName', returnGeometry: 'true',
      maxAllowableOffset: String(.002 / 2 ** Math.max(0, map.getZoom() - 6))
    });
    url = `${fireEndpoint}?${params}`;
  } else {
    url = '/api/hotspots?' + new URLSearchParams({ sensor: id, bounds: bounds.join(',') });
  }
  const status = $(`${id}-status`);
  try {
    if (bounds[0] >= bounds[2] || bounds[1] >= bounds[3]) {
      map.getSource(id).setData(collection([]));
      status.textContent = 'No coverage in view';
      return;
    }
    const response = await fetch(url, {
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(35000)])
    });
    const data = await response.json();
    if (!response.ok || data.type !== 'FeatureCollection' || !Array.isArray(data.features)) throw new Error();
    if (controller.signal.aborted) return;
    map.getSource(id).setData(data);
    const count = data.count ?? data.features.length;
    if (id === 'fire') {
      status.textContent = count ? `NIFC · ${count} in view` : 'NIFC · No wildfire perimeters in view';
    } else {
      const shown = count > data.features.length ? ` (showing ${data.features.length.toLocaleString()})` : '';
      const detected = count ? `${count.toLocaleString()} in view${shown}` : 'No detections in view';
      status.textContent = `Last 24 hours · ${detected}${data.partial ? ' · Partial feed' : ''}`;
    }
  } catch {
    if (controller.signal.aborted) return;
    map.getSource(id).setData(collection([]));
    status.textContent = id === 'fire' ? 'NIFC perimeters unavailable' : 'NASA FIRMS feed unavailable';
  }
}

function initMap() {
  const sources = Object.fromEntries(Object.entries(bases).map(([id, [url, attribution]]) =>
    [id, { type: 'raster', tiles: [url], tileSize: 256, maxzoom: 16, attribution }]));
  sources.elevation = {
    type: 'raster-dem', encoding: 'terrarium', tileSize: 256, maxzoom: 14,
    tiles: ['https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png'],
    attribution: 'Mapzen elevation tiles'
  };
  try {
    map = new Map({
      container: 'map', center: START, zoom: 11, maxZoom: 18, renderWorldCopies: false,
      style: { version: 8, sources, layers: [
        { id: 'background', type: 'background', paint: { 'background-color': '#d8e2d9' } },
        ...Object.keys(bases).map(id => ({ id, type: 'raster', source: id, layout: { visibility: 'none' } }))
      ] }
    });
  } catch {
    $('pick').disabled = true;
    setMapStatus('MapLibre requires WebGL. Enable hardware acceleration and reload.');
    return;
  }
  map.addControl(new NavigationControl({ visualizePitch: true }), 'top-right');
  map.addControl(new ScaleControl({ unit: 'imperial' }), 'bottom-left');
  map.on('load', () => {
    ready = true;
    $('terrain-view').disabled = false;
    flowTracer = new FlowTracer($('flow-canvas'), map);
    updateFlow();
    $('fit-run').disabled = !run;
    fitRun();
    map.addSource('model-wind', { type: 'geojson', tolerance: 0, data: collection([]) });
    for (const [id, color, width] of [['model-wind-halo', '#fff', 4], ['model-wind', '#7538c0', 2.4]]) {
      map.addLayer({ id, type: 'line', source: 'model-wind',
        layout: { visibility: 'none', 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': color, 'line-width': width } });
    }
    map.addSource('fire', { type: 'geojson', data: collection([]), attribution: 'NIFC WFIGS' });
    map.addLayer({ id: 'fire-fill', type: 'fill', source: 'fire',
      paint: { 'fill-color': '#e92e39', 'fill-opacity': .15 } });
    map.addLayer({ id: 'fire-halo', type: 'line', source: 'fire',
      paint: { 'line-color': '#481b27', 'line-width': 4 } });
    map.addLayer({ id: 'fire', type: 'line', source: 'fire',
      paint: { 'line-color': '#ff525c', 'line-width': 2 } });
    for (const [id, color, radius] of [['modis', '#ff981e', 5], ['viirs', '#f0259c', 3]]) {
      map.addSource(id, { type: 'geojson', data: collection([]), attribution: 'NASA FIRMS' });
      map.addLayer({ id, type: 'circle', source: id,
        paint: { 'circle-color': color, 'circle-radius': radius, 'circle-stroke-color': '#391b23', 'circle-stroke-width': 1 } });
    }
    map.addSource('transect', { type: 'geojson', data: collection([]) });
    map.addLayer({ id: 'transect-line', type: 'line', source: 'transect',
      paint: { 'line-color': '#23304f', 'line-width': 4 } });
    map.addLayer({ id: 'transect-points', type: 'circle', source: 'transect',
      paint: { 'circle-color': '#23304f', 'circle-radius': 5, 'circle-stroke-color': '#fff', 'circle-stroke-width': 1 } });
    curtain = new TransectCurtain();
    map.addLayer(curtain);
    updateCurtain();
    drawGrid();
    updateModelWind();
    applyLayers();
    refreshWindHeight();
    queueFireOverlays();
  });
  map.on('error', event => {
    if (event.sourceId === base) setMapStatus('Basemap unavailable · grid data stays visible');
    if (event.sourceId === 'elevation' && map.getTerrain()) setMapStatus('Elevation tiles unavailable');
  });
  map.on('moveend', queueFireOverlays);
  map.on('click', event => {
    const point = event.lngLat.wrap().toArray();
    if (picking) {
      setCoordinates(point);
      setPicking(false);
      $('location-status').textContent = 'Center selected.';
      if (matchMedia('(max-width: 740px)').matches) $('location').scrollIntoView({block: 'center'});
    } else if (drawingTransect) {
      selectTransectPoint(point);
    } else if (run) {
      inspected = point;
      showReading();
    }
  });
}

function hasVolume() {
  return Boolean(savedRunId && run?.volumeHours?.[hour]);
}

function displayedHeight() {
  return windCells ? sampledHeight : run.heightFt;
}

async function fetchVolume(height, controller, endpoints) {
  const params = new URLSearchParams({ hour, height });
  if (endpoints) params.set('transect', endpoints.flat().join(','));
  const response = await fetch(`/api/runs/${savedRunId}/volume?${params}`, { signal: controller.signal });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error);
  if (!data.cells.some(value => value !== null)) throw new Error('No wind samples are available at these coordinates and heights.');
  return data;
}

async function refreshWindHeight() {
  heightRequest?.abort();
  if (!run) return;
  const available = hasVolume();
  $('height-form').hidden = !available;
  $('select-transect').hidden = !available;
  $('select-transect').disabled = !ready;
  if (!available && drawingTransect) setTransectDrawing(false);
  const status = $('height-status');
  status.textContent = available ? '' : '3D wind data is unavailable for this hour.';
  if (!available || heightFt === run.heightFt) {
    if (windCells) setWindCells(null);
    return;
  }
  const request = heightRequest = new AbortController();
  status.textContent = `Sampling wind at ${heightFt} ft AGL…`;
  try {
    const result = await fetchVolume(heightFt, request);
    if (request.signal.aborted) return;
    sampledHeight = heightFt;
    setWindCells(result.cells);
    status.textContent = '';
  } catch (error) {
    if (request.signal.aborted) return;
    setWindCells(null);
    status.textContent = error.message;
  }
}

function setWindCells(cells) {
  windCells = cells;
  updateWindSummary();
  map?.getSource('wind')?.setData(vectorFeatures(windCells ?? run.frames[hour].cells));
  showReading();
}

function setTransectDrawing(value) {
  drawingTransect = value;
  $('select-transect').setAttribute('aria-pressed', value);
  if (map) map.getCanvas().style.cursor = value ? 'crosshair' : '';
  setTransectPrompt(value ? 'Select the start of the transect inside the simulation.' : '');
}

function setTransectPrompt(message) {
  $('transect-prompt').textContent = message;
  $('transect-prompt').hidden = !message;
}

function drawTransect() {
  const features = transect.map(point => ({ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: point } }));
  if (transect.length === 2) features.push({ type: 'Feature', properties: {},
    geometry: { type: 'LineString', coordinates: transect } });
  map?.getSource('transect')?.setData(collection(features));
}

function clearTransect() {
  profileRequest?.abort();
  transect = [];
  profileData = null;
  updateCurtain();
  $('profile-chart').hidden = true;
  $('profile-panel').hidden = true;
  $('curtain-controls').hidden = true;
  $('profile-detail').textContent = '';
  setTransectDrawing(false);
  drawTransect();
}

function selectTransectPoint(point) {
  const [lon, lat] = point;
  const [w, s, e, n] = run.bounds;
  if (lon < w || lon > e || lat < s || lat > n || (transect.length && point.every((v, i) => v === transect[0][i]))) {
    setTransectPrompt('Choose a distinct point inside the simulation extent.');
    return;
  }
  transect.push(point);
  drawTransect();
  if (transect.length === 1) {
    setTransectPrompt('Select the end of the transect.');
    return;
  }
  setTransectDrawing(false);
  $('show-curtain').checked = true;
  $('curtain-controls').hidden = false;
  $('profile-panel').hidden = false;
  refreshProfile();
}

async function refreshProfile() {
  profileRequest?.abort();
  if (transect.length !== 2) return;
  const status = $('profile-status');
  $('profile-chart').hidden = true;
  $('profile-detail').textContent = '';
  profileData = null;
  updateCurtain();
  if (!hasVolume()) {
    status.textContent = 'This hour has no saved VTK volume.';
    return;
  }
  const request = profileRequest = new AbortController();
  status.textContent = 'Sampling the vertical wind profile…';
  try {
    const data = await fetchVolume($('profile-height').valueAsNumber, request, transect);
    if (request.signal.aborted) return;
    drawProfile(data);
    status.textContent = '';
  } catch (error) {
    if (!request.signal.aborted) status.textContent = error.message;
  }
}

function updateCurtain() {
  curtain?.setProfile($('show-curtain').checked ? profileData : null);
}

$('show-curtain').addEventListener('change', updateCurtain);

const profilePlot = { x: 70, y: 19, w: 625, h: 185 };

function drawProfile(data) {
  profileData = data;
  updateCurtain();
  const canvas = $('profile-chart');
  const ctx = canvas.getContext('2d');
  const { x, y, w, h } = profilePlot;
  const maximum = Math.max(...data.cells.filter(value => value !== null), 0);
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  data.cells.forEach((value, index) => {
    ctx.fillStyle = value === null ? '#e7eae9' : windColor(value, maximum);
    ctx.fillRect(x + index % data.cols * w / data.cols, y + Math.floor(index / data.cols) * h / data.rows,
      Math.ceil(w / data.cols), Math.ceil(h / data.rows));
  });
  ctx.beginPath();
  const maxVector = Math.max(1, ...data.vectors.map(vector => vector ? Math.hypot(...vector) : 0));
  for (const { row, col, vector: [along, up, cross] } of profileArrows(data)) {
    const px = x + (col + .5) * w / data.cols, py = y + (row + .5) * h / data.rows;
    for (const [start, end] of arrowLines(px, py, along * 19 / maxVector, -up * 19 / maxVector)) {
      ctx.moveTo(...start);
      ctx.lineTo(...end);
    }
    if (Math.abs(cross) > .5) {
      ctx.moveTo(px + 2.5, py);
      ctx.arc(px, py, 2.5, 0, Math.PI * 2);
      if (cross > 0) {
        ctx.moveTo(px + .5, py);
        ctx.lineTo(px - .5, py);
      } else {
        ctx.moveTo(px - 1.3, py - 1.3);
        ctx.lineTo(px + 1.3, py + 1.3);
        ctx.moveTo(px - 1.3, py + 1.3);
        ctx.lineTo(px + 1.3, py - 1.3);
      }
    }
  }
  ctx.strokeStyle = '#131b25';
  ctx.lineWidth = 3;
  ctx.stroke();
  ctx.strokeStyle = '#fff';
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.fillStyle = '#20332d';
  ctx.font = '15px system-ui';
  ctx.textAlign = 'right';
  for (let i = 0; i <= 4; i++) ctx.fillText(Math.round(data.heightFt * (1 - i / 4)), x - 6, y + i * h / 4 + 5);
  ctx.save();
  ctx.translate(15, y + h / 2);
  ctx.rotate(-Math.PI / 2);
  ctx.textAlign = 'center';
  ctx.fillText('Height (ft AGL)', 0, 0);
  ctx.restore();
  ctx.textAlign = 'left';
  ctx.fillText('0', x, y + h + 19);
  ctx.textAlign = 'right';
  ctx.fillText(`${data.distanceMiles.toFixed(2)} mi`, x + w, y + h + 19);
  ctx.textAlign = 'center';
  ctx.fillText('Distance along transect', x + w / 2, y + h + 19);
  WIND_COLORS.forEach((color, i) => {
    const width = w / WIND_COLORS.length;
    ctx.fillStyle = color;
    ctx.fillRect(x + i * width, 238, width, 8);
    ctx.fillStyle = '#20332d';
    ctx.fillText(`${(maximum * (i + 1) / WIND_COLORS.length).toFixed(1)} mph`, x + (i + .5) * width, 267);
  });
  canvas.hidden = false;
}

$('height-form').addEventListener('submit', event => {
  event.preventDefault();
  if (!hasVolume()) return;
  heightFt = $('wind-height').valueAsNumber;
  refreshWindHeight();
});
$('profile-form').addEventListener('submit', event => {
  event.preventDefault();
  refreshProfile();
});
$('select-transect').addEventListener('click', () => {
  if (!hasVolume() || !ready) return;
  const start = !drawingTransect;
  clearTransect();
  if (start) {
    setPicking(false);
    setTransectDrawing(true);
  }
});
$('clear-transect').addEventListener('click', clearTransect);
$('profile-chart').addEventListener('pointermove', event => {
  if (!profileData) return;
  const canvas = event.currentTarget;
  const box = canvas.getBoundingClientRect();
  const x = ((event.clientX - box.left) * canvas.width / box.width - profilePlot.x) / profilePlot.w;
  const y = ((event.clientY - box.top) * canvas.height / box.height - profilePlot.y) / profilePlot.h;
  if (x < 0 || x >= 1 || y < 0 || y >= 1) return;
  const { cells, vectors, rows, cols, heightFt, distanceMiles } = profileData;
  const row = Math.floor(y * rows), col = Math.floor(x * cols);
  const speed = cells[row * cols + col];
  const vector = vectors[row * cols + col];
  const detail = vector ? ` · Along ${vector[0].toFixed(1)} · Up ${vector[1].toFixed(1)} · Left ${vector[2].toFixed(1)} mph` : '';
  $('profile-detail').textContent = `${(col * distanceMiles / (cols - 1)).toFixed(2)} mi · ${Math.round(heightFt * (1 - row / (rows - 1)))} ft AGL · ${speed === null ? 'No data' : speed.toFixed(1) + ' mph'}${detail}`;
});

function notice(message) {
  clearTimeout(noticeTimer);
  $('file-status').textContent = message;
  $('file-status').hidden = false;
  noticeTimer = setTimeout(() => { $('file-status').hidden = true; }, 8500);
}

$('format').addEventListener('change', () => {
  try {
    const coordinates = readCoordinates();
    format = $('format').value;
    setCoordinates(coordinates);
    $('location-status').textContent = '';
  } catch (error) {
    $('format').value = format;
    $('location-status').textContent = error.message;
  }
});
$('pick').addEventListener('click', () => setPicking(!picking));
async function refreshLiveOutput() {
  const response = await fetch('/api/live/progress', { signal: AbortSignal.timeout(3000) });
  if (!response.ok) return;
  const { started, lines } = await response.json();
  if (started === null) return;
  const seconds = Math.max(0, Math.floor((Date.now() - started) / 1000));
  $('live-elapsed').textContent = `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
  liveLines = lines;
  renderLiveOutput();
}

function renderLiveOutput() {
  if (!logCenter || !liveLines.length) return;
  const formatter = timestampFormatter(forecastTimeZone(logCenter));
  const log = $('live-output');
  const text = liveLines.map(line => line.replace(/(Simulation time is )(.+ (?:GMT|UTC))$/, (match, label, utc) => {
    const time = Date.parse(utc);
    return Number.isFinite(time) ? label + formatter.format(time) : match;
  })).join('\n');
  if (log.textContent === text || !text) return;
  const atBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 8;
  log.textContent = text;
  if (atBottom) log.scrollTop = log.scrollHeight;
}

const simulationNameInput = $('simulation-name');
simulationNameInput.addEventListener('input', () => {
  if (simulationNameInput.hasAttribute('aria-invalid')) {
    simulationNameInput.removeAttribute('aria-invalid');
    $('live-status').textContent = '';
  }
});

$('location').addEventListener('submit', async event => {
  event.preventDefault();
  if ($('live').disabled) return;
  const status = $('live-status');
  const name = simulationNameInput.value.trim();
  if (!name || name.length > 100) {
    status.textContent = name ? 'Use 100 characters or fewer for the simulation name.' : 'Enter a simulation name.';
    simulationNameInput.setAttribute('aria-invalid', 'true');
    simulationNameInput.focus();
    return;
  }

  let center, hours, token;
  try {
    center = readCoordinates();
    boundsFor(center);
    hours = forecastHours();
    token = Array.from(crypto.getRandomValues(new Uint8Array(16)),
      byte => byte.toString(16).padStart(2, '0')).join('');
  } catch (error) {
    status.textContent = error.message;
    return;
  }

  setPicking(false);
  liveToken = token;
  $('live').disabled = true;
  $('cancel-live').disabled = false;
  $('cancel-live').hidden = false;
  status.textContent = 'Starting live forecast. Trying HRRR first, then RAP if needed.';
  $('live-progress').hidden = false;
  $('live-elapsed').textContent = '';
  $('live-output').textContent = 'Waiting for WindNinja output…';
  logCenter = center;
  liveLines = [];
  const refresh = () => refreshLiveOutput().catch(() => {});
  const progressTimer = setInterval(refresh, 1000);
  try {
    const response = await fetch('/api/live', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Jumpster-Run': token }, body: JSON.stringify({ center, hours, name })
    });
    const result = await response.json();
    if (result.canceled) {
      status.textContent = 'Simulation canceled.';
      return;
    }
    if (!response.ok) throw new Error(result.error);
    openRun(validateRun(result), result.savedId);
    status.textContent = 'Simulation complete and saved.';
    refreshLibrary(result.savedId);
  } catch (error) {
    status.textContent = `Live run unavailable. ${error.message}`;
  } finally {
    liveToken = null;
    $('cancel-live').hidden = true;
    clearInterval(progressTimer);
    await refresh();
    $('live').disabled = false;
  }
});
$('cancel-live').addEventListener('click', async () => {
  const token = liveToken;
  if (!token) return;
  const button = $('cancel-live');
  const status = $('live-status');
  button.disabled = true;
  status.textContent = 'Canceling simulation…';
  try {
    const response = await fetch('/api/live', {
      method: 'DELETE', headers: { 'X-Jumpster-Run': token }
    });
    if (!response.ok) throw new Error('Cancellation request did not reach an active simulation.');
  } catch (error) {
    if (liveToken !== token) return;
    status.textContent = error.message;
    button.disabled = false;
  }
});
zoneSelect.addEventListener('change', () => {
  if (run) {
    updateTimeline();
    selectHour(hour);
  }
  renderLiveOutput();
});
$('fit-run').addEventListener('click', () => fitRun(450));
$('exaggeration').addEventListener('input', () => {
  const value = Number($('exaggeration').value);
  $('exaggeration-value').textContent = `${value.toFixed(1)}×`;
  if (map.getTerrain()) map.setTerrain({ source: 'elevation', exaggeration: value });
});
$('terrain-view').addEventListener('click', () => {
  const enabled = !map.getTerrain();
  $('terrain-view').setAttribute('aria-pressed', enabled);
  setMapStatus('');
  $('terrain-scale').hidden = !enabled;
  map.setTerrain(enabled ? { source: 'elevation', exaggeration: Number($('exaggeration').value) } : null);
  map.easeTo({ pitch: enabled ? 55 : 0, duration: 450 });
});
document.querySelectorAll('[data-base]').forEach(button => {
  button.addEventListener('click', () => {
    base = button.dataset.base;
    document.querySelectorAll('[data-base]').forEach(item => item.setAttribute('aria-pressed', item === button));
    if (map) setMapStatus('');
    applyLayers();
  });
});
$('model-wind-toggle').addEventListener('change', updateModelWind);
$('flow-toggle').addEventListener('change', () => updateFlow());
for (const id of ['wind-toggle', 'uprime-toggle', ...Object.keys(overlayLayers).map(id => `${id}-toggle`)]) {
  $(id).addEventListener('change', () => {
    applyLayers();
    if (id.slice(0, -7) in overlayLayers) queueFireOverlays();
    if (id === 'wind-toggle') updateWindKeyVisibility();
  });
}
$('prev').addEventListener('click', () => selectHour(hour - 1));
$('next').addEventListener('click', () => selectHour(hour + 1));
['peak-wind', 'peak-uprime'].forEach((id, index) => $(id).addEventListener('click', () => {
  const cell = peakIndices[index];
  if (cell < 0) return;
  const [w, s, e, n] = run.bounds;
  inspected = [w + (cell % run.cols + .5) / run.cols * (e - w),
    n - (Math.floor(cell / run.cols) + .5) / run.rows * (n - s)];
  setPicking(false);
  showReading();
  if (ready && !map.getBounds().contains(inspected)) map.easeTo({ center: inspected });
}));
$('open').addEventListener('click', () => $('file').click());
$('file').addEventListener('change', async () => {
  const [file] = $('file').files;
  $('file').value = '';
  if (!file) return;
  try {
    if (file.size > 160_000_000) throw new Error('The file exceeds the 160 MB import limit.');
    openRun(validateRun(JSON.parse(await file.text())));
    notice(`Opened ${file.name}`);
  } catch (error) {
    notice(`Could not open run. ${error.message}`);
  }
});
$('save').addEventListener('click', () => {
  const url = URL.createObjectURL(new Blob([JSON.stringify(run)], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = `jumpster-${run.name || run.frames[0].time.slice(0, 10)}.json`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});

const previousRuns = $('previous-runs');
const libraryStatus = $('library-status');

function updateLibraryActions(busy = false) {
  $('load-previous').disabled = busy || !previousRuns.value;
  $('delete-previous').disabled = busy || !previousRuns.value;
}

async function refreshLibrary(selected = previousRuns.value) {
  try {
    const response = await fetch('/api/runs');
    if (!response.ok) throw new Error('Could not list previous simulations.');
    const entries = await response.json();
    previousRuns.replaceChildren(...entries.map(entry =>
      new Option(`${entry.name} · ${entry.hours} h · ${entry.source}`, entry.id)));
    previousRuns.value = selected;
    if (!previousRuns.value && entries.length) previousRuns.selectedIndex = 0;
    libraryStatus.textContent = entries.length ? '' : 'No saved simulations.';
  } catch (error) {
    libraryStatus.textContent = error.message;
  } finally {
    updateLibraryActions();
  }
}

previousRuns.addEventListener('change', () => updateLibraryActions());
$('load-previous').addEventListener('click', async () => {
  const id = previousRuns.value;
  if (!id) return;
  updateLibraryActions(true);
  try {
    const response = await fetch(`/api/runs/${id}`);
    if (!response.ok) throw new Error('Could not load the selected simulation.');
    const saved = validateRun(await response.json());
    openRun(saved, id);
    libraryStatus.textContent = `Loaded ${saved.name}.`;
  } catch (error) {
    libraryStatus.textContent = error.message;
  } finally {
    updateLibraryActions();
  }
});
$('delete-previous').addEventListener('click', async () => {
  const option = previousRuns.selectedOptions[0];
  if (!option || !confirm(`Delete “${option.textContent}” from previous simulations?`)) return;
  updateLibraryActions(true);
  try {
    const response = await fetch(`/api/runs/${option.value}`, {
      method: 'DELETE', headers: { 'X-Jumpster-Library': 'delete' }
    });
    if (!response.ok) throw new Error('Could not delete the selected simulation.');
    if (savedRunId === option.value) {
      savedRunId = null;
      clearTransect();
      refreshWindHeight();
    }
    await refreshLibrary();
    libraryStatus.textContent = 'Simulation deleted.';
  } catch (error) {
    libraryStatus.textContent = error.message;
  } finally {
    updateLibraryActions();
  }
});

setCoordinates(START);
initMap();
refreshLibrary();
