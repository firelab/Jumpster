const base = 'https://firms.modaps.eosdis.nasa.gov/data/active_fire/';
const sources = {
  modis: ['modis-c6.1/csv/MODIS_C6_1_Global_24h.csv'],
  viirs: [
    'viirs/c2/csv/SUOMI_VIIRS_C2_Global_24h.csv',
    'noaa-20-viirs-c2/csv/J1_VIIRS_C2_Global_24h.csv',
    'noaa-21-viirs-c2/csv/J2_VIIRS_C2_Global_24h.csv'
  ]
};
const cache = new Map();
const limit = 12000;

export function parseHotspots(csv) {
  const [header, ...lines] = csv.trim().split(/\r?\n/);
  const fields = header.replace(/^\uFEFF/, '').split(',');
  const lat = fields.indexOf('latitude'), lon = fields.indexOf('longitude');
  if (lat < 0 || lon < 0) throw new Error('Unexpected FIRMS data format.');
  return lines.flatMap(line => {
    const fields = line.split(',');
    const latitude = Number(fields[lat]), longitude = Number(fields[lon]);
    return fields[lat]?.trim() && fields[lon]?.trim() && Number.isFinite(latitude) &&
      Number.isFinite(longitude) && Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180
      ? [[longitude, latitude]] : [];
  });
}

async function download(path) {
  const existing = cache.get(path);
  if (existing && existing.until > Date.now()) return existing.data;
  const data = (async () => {
    const response = await fetch(base + path, { signal: AbortSignal.timeout(20000) });
    if (!response.ok) throw new Error(`FIRMS returned HTTP ${response.status}.`);
    return parseHotspots(await response.text());
  })();
  cache.set(path, { until: Date.now() + 5 * 60_000, data });
  try {
    return await data;
  } catch (error) {
    cache.delete(path);
    throw error;
  }
}

export async function hotspots(sensor, [west, south, east, north]) {
  const downloads = await Promise.allSettled(sources[sensor].map(download));
  const available = downloads.filter(result => result.status === 'fulfilled');
  if (!available.length) throw new Error('FIRMS hotspot feed unavailable.');
  const matches = available.flatMap(({ value }) => value.filter(([lon, lat]) =>
    lon >= west && lon <= east && lat >= south && lat <= north));
  const stride = Math.max(1, Math.ceil(matches.length / limit));
  return {
    type: 'FeatureCollection',
    count: matches.length,
    partial: available.length !== downloads.length,
    features: matches.filter((_, i) => i % stride === 0).map(coordinates => ({
      type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates }
    }))
  };
}
