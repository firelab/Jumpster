import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';

const metersPerFoot = .3048;
const milesPerHour = 1 / .44704;
const rad = Math.PI / 180;

// WindNinja builds vary in the order of the horizontal DIMENSIONS labels.
export function parseVolume(bytes) {
  const header = bytes.subarray(0, 1024).toString('latin1');
  const match = /\bBINARY\s+DATASET STRUCTURED_GRID\s+DIMENSIONS (\d+) (\d+) (\d+)\s+POINTS (\d+) double\r?\n/.exec(header);
  if (!match) throw new Error('Unsupported WindNinja VTK header.');
  const [first, second, layers, count] = match.slice(1).map(Number);
  const plane = first * second;
  const points = match.index + match[0].length;
  const endPoints = points + count * 24;
  const vectors = /^\s*POINT_DATA (\d+)\s+VECTORS wind_vectors double\r?\n/.exec(
    bytes.subarray(endPoints, endPoints + 128).toString('latin1'));
  if (first < 2 || second < 2 || layers < 2 || count !== plane * layers ||
      !vectors || Number(vectors[1]) !== count || bytes.length < endPoints + vectors[0].length + count * 24) {
    throw new Error('Incomplete WindNinja wind volume.');
  }
  const flow = endPoints + vectors[0].length;
  const west = bytes.readDoubleBE(points), south = bytes.readDoubleBE(points + 8);
  const yAt = index => bytes.readDoubleBE(points + index * 24 + 8);
  const cols = yAt(first) > south && yAt(first - 1) === south ? first : second;
  const rows = plane / cols;
  const dx = bytes.readDoubleBE(points + 24) - west;
  const dy = yAt(cols) - south;
  if (![west, south, dx, dy].every(Number.isFinite) || dx <= 0 || dy <= 0 || yAt(cols - 1) !== south) {
    throw new Error('Invalid WindNinja volume coordinates.');
  }

  function sample(x, y, heightMeters) {
    const col = Math.round((x - west) / dx), row = Math.round((y - south) / dy);
    if (col < 0 || col >= cols || row < 0 || row >= rows) return null;
    const base = row * cols + col;
    const elevation = index => bytes.readDoubleBE(points + index * 24 + 16);
    const target = elevation(base) + heightMeters;
    let below = base, above = base;
    while (elevation(above) < target && above + plane < count) {
      below = above;
      above += plane;
    }
    const high = elevation(above), low = elevation(below);
    if (target > high || target < low) return null;
    const fraction = high === low ? 0 : (target - low) / (high - low);
    const result = [];
    for (let component = 0; component < 3; component++) {
      const a = bytes.readDoubleBE(flow + below * 24 + component * 8);
      const b = bytes.readDoubleBE(flow + above * 24 + component * 8);
      if (![a, b].every(Number.isFinite) || a === -9999 || b === -9999) return null;
      result.push(a + (b - a) * fraction);
    }
    return result;
  }
  return { sample };
}

function project(points, projection) {
  return new Promise((resolve, reject) => {
    const child = spawn('gdaltransform', ['-s_srs', 'EPSG:4326', '-t_srs', projection], {
      stdio: ['pipe', 'pipe', 'ignore']
    });
    let output = '';
    child.stdout.setEncoding('utf8').on('data', chunk => { output += chunk; });
    child.stdin.on('error', reject);
    child.on('error', reject);
    child.on('close', code => {
      const projected = output.trim().split('\n').map(line => line.trim().split(/\s+/).slice(0, 2).map(Number));
      if (code || projected.length !== points.length || projected.some(point => !point.every(Number.isFinite))) {
        reject(new Error('Could not project coordinates onto the WindNinja wind mesh.'));
      } else {
        resolve(projected);
      }
    });
    child.stdin.end(points.map(point => point.join(' ')).join('\n') + '\n');
  });
}

const rounded = value => Math.round(value * 1000) / 1000;

export async function queryVolume(path, projection, run, query) {
  const volume = parseVolume(await readFile(path));
  if (query.transect) {
    const [start, end] = query.transect;
    const cols = 72, rows = 32;
    const sites = Array.from({ length: cols }, (_, i) => start.map((a, axis) => a + (end[axis] - a) * i / (cols - 1)));
    const points = await project(sites, projection);
    const distanceMiles = Math.hypot(points.at(-1)[0] - points[0][0], points.at(-1)[1] - points[0][1]) / 1609.344;
    const direction = points.map((_, col) => {
      const before = points[Math.max(0, col - 1)], after = points[Math.min(cols - 1, col + 1)];
      const dx = after[0] - before[0], dy = after[1] - before[1];
      const length = Math.hypot(dx, dy);
      return [dx / length, dy / length];
    });
    const vectors = Array.from({ length: rows * cols }, (_, index) => {
      const height = query.heightFt * (1 - Math.floor(index / cols) / (rows - 1));
      const value = volume.sample(...points[index % cols], height * metersPerFoot);
      if (!value) return null;
      const [u, v, w] = value;
      const [east, north] = direction[index % cols];
      return [u * east + v * north, w, v * east - u * north].map(component => rounded(component * milesPerHour));
    });
    const cells = vectors.map(value => value ? rounded(Math.hypot(value[0], value[2])) : null);
    return { cols, rows, cells, vectors, sites, distanceMiles, heightFt: query.heightFt };
  }

  const [west, south, east, north] = run.bounds;
  const sites = [];
  for (let row = 0; row < run.rows; row++) {
    const lat = north - (row + .5) * (north - south) / run.rows;
    for (let col = 0; col < run.cols; col++) {
      const lon = west + (col + .5) * (east - west) / run.cols;
      sites.push([lon, lat], [lon, lat + .0001]);
    }
  }
  const xy = await project(sites, projection);
  const cells = [];
  for (let i = 0; i < xy.length; i += 2) {
    const [x, y] = xy[i];
    const value = volume.sample(x, y, query.heightFt * metersPerFoot);
    if (!value) {
      cells.push(null);
      continue;
    }
    const [u, v] = value;
    // Express the direction in degrees from true north, not projected grid north.
    const gridBearing = Math.atan2(-u, -v);
    const northBearing = Math.atan2(xy[i + 1][0] - x, xy[i + 1][1] - y);
    const direction = (rounded((gridBearing - northBearing) / rad) + 360) % 360;
    cells.push([rounded(Math.hypot(u, v) * milesPerHour), direction]);
  }
  return { cells };
}
