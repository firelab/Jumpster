export const WIND_COLORS = ['#0000ff', '#00ff00', '#ffff00', '#ff7f00', '#ff0000'];

export function windColor(speed, maximum) {
  const interval = maximum / WIND_COLORS.length;
  const index = WIND_COLORS.findIndex((_, i) => speed <= (i + 1) * interval);
  return WIND_COLORS[index === -1 ? WIND_COLORS.length - 1 : index];
}

export const DEFAULT_FORECAST_HOURS = 12;
export const MAX_FORECAST_HOURS = 24;

export function validateForecastHours(hours) {
  if (!Number.isInteger(hours) || hours < 1 || hours > MAX_FORECAST_HOURS) {
    throw new Error(`Enter a whole number of forecast hours from 1 to ${MAX_FORECAST_HOURS}.`);
  }
  return hours;
}

export const START = [-114.38, 45.94];
const uprimeStops = [[0, [0, 0, 255]], [2, [0, 255, 0]], [3, [255, 255, 0]], [5, [255, 0, 0]]];
export const LAT_LIMIT = 85.05112878;
const rad = Math.PI / 180;

export function uprimeColor(mph) {
  const index = uprimeStops.findIndex(([stop]) => mph < stop);
  if (index === -1) return [255, 0, 0, 255];
  const [low, start] = uprimeStops[index - 1];
  const [high, end] = uprimeStops[index];
  const amount = (mph - low) / (high - low);
  return [...start.map((value, channel) => Math.round(value + amount * (end[channel] - value))), 255];
}

export function mercatorGridRows(south, north, rows) {
  const mercatorY = lat => Math.asinh(Math.tan(lat * rad));
  const top = mercatorY(north), bottom = mercatorY(south);
  const height = rows * 4;
  return Array.from({ length: height }, (_, y) => {
    const latitude = Math.atan(Math.sinh(top + (bottom - top) * (y + .5) / height)) / rad;
    return Math.min(rows - 1, Math.max(0, Math.floor((north - latitude) * rows / (north - south))));
  });
}

export function parseCoordinate(value, format, axis) {
  const pattern = format === 'dd' ? /^([+-]?\d+(?:\.\d+)?)\s*°?\s*([NSEW])?$/i
    : format === 'ddm' ? /^([+-]?\d+)[\s°]+(\d+(?:\.\d+)?)\s*['′]?\s*([NSEW])?$/i
      : /^([+-]?\d+)[\s°]+(\d+)[\s'′]+(\d+(?:\.\d+)?)\s*["″]?\s*([NSEW])?$/i;
  const match = value.trim().match(pattern);
  const label = axis === 'lat' ? 'Latitude' : 'Longitude';
  if (!match) throw new Error(`Enter ${label.toLowerCase()} in the selected format.`);
  const hemisphere = match.at(-1)?.toUpperCase();
  const degrees = Number(match[1]);
  const minutes = format === 'dd' ? 0 : Number(match[2]);
  const seconds = format === 'dms' ? Number(match[3]) : 0;
  const allowed = axis === 'lat' ? 'NS' : 'EW';
  if ((hemisphere && !allowed.includes(hemisphere)) || (hemisphere && /^[+-]/.test(match[1])) ||
      minutes >= 60 || seconds >= 60) throw new Error(`Check ${label.toLowerCase()} minutes, seconds, and hemisphere.`);
  const magnitude = Math.abs(degrees) + minutes / 60 + seconds / 3600;
  if (magnitude > (axis === 'lat' ? 90 : 180)) throw new Error(`${label} is outside its valid range.`);
  return (hemisphere === 'S' || hemisphere === 'W' || match[1].startsWith('-')) ? -magnitude : magnitude;
}

export function formatCoordinate(value, format, axis) {
  const hemisphere = axis === 'lat' ? (value < 0 ? 'S' : 'N') : (value < 0 ? 'W' : 'E');
  const amount = Math.abs(value);
  if (format === 'dd') return value.toFixed(6);
  if (format === 'ddm') {
    const thousandths = Math.round(amount * 60000);
    return `${Math.floor(thousandths / 60000)}° ${((thousandths % 60000) / 1000).toFixed(3)}′ ${hemisphere}`;
  }
  const hundredths = Math.round(amount * 360000);
  return `${Math.floor(hundredths / 360000)}° ${Math.floor(hundredths / 6000) % 60}′ ${((hundredths % 6000) / 100).toFixed(2)}″ ${hemisphere}`;
}

export function boundsFor([lon, lat]) {
  const halfLat = 4023.36 / 6371008.8 / rad;
  const halfLon = halfLat / Math.cos(lat * rad);
  const bounds = [lon - halfLon, lat - halfLat, lon + halfLon, lat + halfLat];
  if (bounds[0] < -180 || bounds[2] > 180 || Math.abs(lat) + halfLat > LAT_LIMIT) {
    throw new Error('Choose a center that keeps the full area inside the map and clear of the antimeridian.');
  }
  return bounds;
}

export function validateRun(run) {
  const error = message => { throw new Error(message); };
  if (!run || run.version !== 1 || run.units !== 'mph' || run.heightFt !== 20 ||
      typeof run.source !== 'string' || !run.source.trim() || run.source.length > 160 ||
      typeof run.synthetic !== 'boolean') error('Expected a Jumpster v1 grid with source, synthetic flag, mph and 20 ft AGL.');
  if (run.name !== undefined && (typeof run.name !== 'string' || !run.name.trim() || run.name.length > 100)) {
    error('Invalid simulation name.');
  }
  if (run.primeTopFt !== undefined && (!Number.isFinite(run.primeTopFt) || run.primeTopFt <= 0)) {
    error('The optional u′ column height must be positive.');
  }
  const { bounds, cols, rows, frames, center } = run;
  if (center !== undefined && (!Array.isArray(center) || center.length !== 2 ||
      !center.every(Number.isFinite) || Math.abs(center[0]) > 180 || Math.abs(center[1]) > LAT_LIMIT)) {
    error('Invalid simulation center.');
  }
  if (!Array.isArray(bounds) || bounds.length !== 4 || !bounds.every(Number.isFinite) ||
      bounds[0] < -180 || bounds[2] > 180 || bounds[0] >= bounds[2] ||
      bounds[1] < -LAT_LIMIT || bounds[3] > LAT_LIMIT || bounds[1] >= bounds[3]) error('Invalid map bounds.');
  if (![cols, rows].every(size => Number.isInteger(size) && size > 0 && size <= 512) ||
      !Array.isArray(frames) || frames.length < 1 || frames.length > 48 ||
      cols * rows * frames.length > 3_000_000) error('Invalid grid size or frame count.');
  if (run.modelWinds !== undefined && (!Array.isArray(run.modelWinds) || run.modelWinds.length !== frames.length ||
      !run.modelWinds.every(frame => frame === null || (frame &&
        (frame.spacingMeters === null || (Number.isFinite(frame.spacingMeters) && frame.spacingMeters > 0)) &&
        Array.isArray(frame.points) && frame.points.length <= 250_000 && frame.points.every(point =>
          Array.isArray(point) && point.length === 4 && point.every(Number.isFinite) &&
          Math.abs(point[0]) <= 180 && Math.abs(point[1]) <= LAT_LIMIT && point[2] >= 0 &&
          point[3] >= 0 && point[3] < 360))))) error('Invalid native model winds.');
  let last = -Infinity;
  for (const frame of frames) {
    const time = Date.parse(frame?.time);
    if (typeof frame?.time !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/.test(frame.time) ||
        !Number.isFinite(time) || time <= last) error('Forecast times must be distinct, increasing UTC timestamps.');
    last = time;
    if (!Array.isArray(frame.cells) || frame.cells.length !== cols * rows ||
        !frame.cells.every(cell => cell === null || (Array.isArray(cell) && cell.length === 3 &&
          Number.isFinite(cell[0]) && cell[0] >= 0 && Number.isFinite(cell[1]) && cell[1] >= 0 && cell[1] < 360 &&
          (cell[2] === null || (Number.isFinite(cell[2]) && cell[2] >= 0))))) {
      error('Expected one [speed, direction from, u′] triple or null per grid cell.');
    }
  }
  return run;
}
