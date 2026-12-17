import { spawn } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir, availableParallelism } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { boundsFor, validateRun, validateForecastHours, DEFAULT_FORECAST_HOURS } from './public/grid.js';

const hourlyModels = ['NOMADS-HRRR-CONUS-3-KM', 'NOMADS-RAP-CONUS-13-KM'];
const extendedModels = ['NOMADS-HRRR-CONUS-EXT-3-KM', 'NOMADS-RAP-CONUS-EXT-13-KM'];
const executable = process.env.WINDNINJA_CLI || 'WindNinja_cli';
const forecastStamp = /_(\d{2})-(\d{2})-(\d{4})_(\d{2})(\d{2})_/;
const metersPerSecondPerMph = 0.44704;

function uprimeMph(exported, exportKind) {
  if (exportKind === 'uprime') return exported;
  // The OpenFOAM 11 reader in the local branch leaves the column maximum in
  // k. WindNinja then applies its velocity-unit conversion to that value.
  const k = exported * metersPerSecondPerMph;
  return Math.sqrt(2 * k / 3) / metersPerSecondPerMph;
}

async function command(program, args, cwd, deadline, capture = false, report = null, signal) {
  signal?.throwIfAborted();
  const remaining = deadline - Date.now();
  if (remaining <= 0) throw new Error('The live run exceeded its time budget.');
  return new Promise((resolve, reject) => {
    const child = spawn(program, args, {
      cwd, detached: true, stdio: ['ignore', capture || report ? 'pipe' : 'ignore', 'pipe'],
      env: { ...process.env, VTK_OUT_FORMAT: 'binary', VTK_OUT_AS_NINJA_MESH_COORDINATES: 'FALSE', WRITE_TURBULENCE: 'TRUE', COLMAX_HEIGHT_AGL: '1500', COLMAX_HEIGHT_AGL_UNITS: 'ft',
        NOMADS_HTTP_TIMEOUT: '15', GDAL_HTTP_TIMEOUT: '30', CPL_TMPDIR: cwd }
    });
    let output = '', diagnostic = '', timedOut = false;
    const stop = () => {
      if (child.pid) {
        try { process.kill(-child.pid, 'SIGKILL'); } catch (error) {
          if (error.code !== 'ESRCH') console.error(error.message);
        }
      }
    };
    const timer = setTimeout(() => { timedOut = true; stop(); }, remaining);
    signal?.addEventListener('abort', stop, { once: true });
    function cleanup() {
      clearTimeout(timer);
      signal?.removeEventListener('abort', stop);
    }
    function listen(stream, collect) {
      let pending = '';
      stream.setEncoding('utf8').on('data', chunk => {
        collect(chunk);
        if (!report) return;
        const lines = (pending + chunk).split(/[\r\n]+/);
        pending = lines.pop().slice(-500);
        for (const line of lines) report(line);
      });
      stream.on('end', () => { if (pending) report(pending); });
    }
    if (child.stdout) listen(child.stdout, chunk => { if (capture) output += chunk; });
    listen(child.stderr, chunk => { diagnostic = (diagnostic + chunk).slice(-3000); });
    child.once('error', error => { cleanup(); reject(error); });
    child.once('close', code => {
      cleanup();
      if (signal?.aborted) reject(signal.reason);
      else if (timedOut) reject(new Error(`${program} exceeded its time budget.`));
      else if (code !== 0) reject(new Error(`${program} exited with status ${code}. ${diagnostic.trim()}`));
      else resolve(output);
    });
  });
}

async function readWindGrid(path) {
  const lines = (await readFile(path, 'utf8')).trim().split(/\r?\n/);
  const header = Object.fromEntries(lines.splice(0, 6).map(line => {
    const [key, value] = line.trim().split(/\s+/);
    return [key.toLowerCase(), Number(value)];
  }));
  const { ncols: cols, nrows: rows, cellsize, nodata_value: nodata } = header;
  const west = header.xllcorner ?? header.xllcenter - cellsize / 2;
  const south = header.yllcorner ?? header.yllcenter - cellsize / 2;
  const bounds = [west, south, west + cols * cellsize, south + rows * cellsize];
  const values = lines.join(' ').trim().split(/\s+/).map(Number);
  if (!Number.isInteger(cols) || cols < 1 || cols > 512 || !Number.isInteger(rows) || rows < 1 || rows > 512 ||
      !bounds.every(Number.isFinite) || cellsize <= 0 || values.length !== cols * rows) {
    throw new Error('WindNinja returned an invalid native wind grid.');
  }
  return { cols, rows, bounds, values: values.map(value => value === nodata ? NaN : value) };
}

function sameGrid(a, b) {
  return a.cols === b.cols && a.rows === b.rows && a.bounds.every((edge, i) => edge === b.bounds[i]);
}

async function samples(input, output, grid, directory, deadline, signal) {
  const { bounds, cols, rows } = grid;
  await command('gdalwarp', ['-q', '-overwrite', '-s_srs', 'EPSG:4326', '-t_srs', 'EPSG:4326', '-te',
    ...bounds.map(String), '-ts', String(cols), String(rows), '-r', 'near',
    '-ot', 'Float64', '-srcnodata', '-9999', '-dstnodata', '-9999', input, output], directory, deadline, false, null, signal);
  const xyz = await command('gdal_translate', ['-q', '-of', 'XYZ', output, '/vsistdout/'], directory, deadline, true, null, signal);
  const values = xyz.trim().split('\n').map(line => Number(line.trim().split(/\s+/)[2]));
  if (values.length !== rows * cols) throw new Error('GDAL returned an unexpected grid size.');
  return values;
}

export async function readForecast(directory, startTime, deadline, hours, exportKind, report, signal) {
  const files = await readdir(directory);
  const byTime = new Map();
  for (const file of files) {
    const stamp = file.match(forecastStamp);
    if (!stamp) continue;
    const [, month, day, year, hour, minute] = stamp;
    const time = Date.parse(`${year}-${month}-${day}T${hour}:${minute}:00Z`);
    if (!Number.isFinite(time) || time < startTime || time >= startTime + hours * 3_600_000) continue;
    if (!byTime.has(time)) byTime.set(time, {});
    const rasters = byTime.get(time);
    if (file.endsWith('_vel-4326.asc')) rasters.speed = file;
    else if (file.endsWith('_ang-4326.asc')) rasters.direction = file;
    else if (file.endsWith('_vel.prj')) rasters.projection = file;
    else if (file.endsWith('.vtk') && !file.endsWith('_surf.vtk')) rasters.volume = file;
    else if (/__colMax_.*ColHeightAGL\.tif$/.test(file)) rasters.uprime = file;
  }
  const frames = [], volumes = [];
  let grid;
  for (const [time, rasters] of [...byTime].sort(([a], [b]) => a - b)) {
    if (!rasters.uprime || !rasters.speed || !rasters.direction) continue;
    signal?.throwIfAborted();
    const [speed, direction] = await Promise.all([rasters.speed, rasters.direction]
      .map(file => readWindGrid(join(directory, file))));
    if (!sameGrid(speed, direction) || (grid && !sameGrid(grid, speed))) {
      throw new Error('WindNinja returned mismatched wind grids.');
    }
    grid ??= { cols: speed.cols, rows: speed.rows, bounds: speed.bounds };
    const uprime = await samples(rasters.uprime, `aligned-uprime-${frames.length}.tif`, grid, directory, deadline, signal);
    const cells = speed.values.map((value, index) => {
      const from = direction.values[index], fluctuation = uprime[index];
      if (!Number.isFinite(value) || value < 0 || !Number.isFinite(from) || from < 0 || from > 360) return null;
      const columnMax = Number.isFinite(fluctuation) && fluctuation >= 0
        ? Math.round(uprimeMph(fluctuation, exportKind) * 1000) / 1000 : null;
      return [value, from % 360, columnMax];
    });
    if (cells.some(Boolean)) {
      volumes.push(rasters.volume && rasters.projection ? {
        vtk: join(directory, rasters.volume), projection: join(directory, rasters.projection)
      } : null);
      frames.push({ time: new Date(time).toISOString(), cells });
      report(`Aligned forecast hour ${frames.length} of ${hours}.`);
    }
  }
  return { ...grid, frames, volumes };
}

export async function liveRun(center, report = () => {}, hours = DEFAULT_FORECAST_HOURS, signal, onComplete = run => run) {
  signal?.throwIfAborted();
  if (!Array.isArray(center) || center.length !== 2 || !center.every(Number.isFinite)) {
    throw new Error('Supply a longitude and latitude in decimal degrees.');
  }
  validateForecastHours(hours);
  const bounds = boundsFor(center);
  const exportKind = process.env.JUMPSTER_UPRIME_EXPORT ?? (process.env.WM_PROJECT_VERSION === '11' ? 'scaled-k' : 'uprime');
  if (!['scaled-k', 'uprime'].includes(exportKind)) throw new Error('JUMPSTER_UPRIME_EXPORT must be scaled-k or uprime.');
  const startTime = Math.ceil(Date.now() / 3_600_000) * 3_600_000;
  const deadline = Date.now() + Math.max(19, hours * 3 + 2) * 60_000;
  const args = [
    '--initialization_method', 'wxModelInitialization', '--time_zone', 'Etc/UTC',
    '--forecast_duration', String(hours), '--momentum_flag', 'true',
    '--num_threads', String(Math.min(availableParallelism(), 12)),
    '--mesh_choice', 'fine', '--vegetation', 'brush',
    '--output_wind_height', '20', '--units_output_wind_height', 'ft', '--output_speed_units', 'mph',
    '--write_ascii_output', 'true', '--ascii_out_resolution', '-1', '--units_ascii_out_resolution', 'm', '--ascii_out_proj', 'true', '--ascii_out_geog', 'true',
    '--write_vtk_output', 'true', '--write_goog_output', 'true', '--turbulence_output_flag', 'true'
  ];
  for (let i = 0; i < hours; i++) {
    const time = new Date(startTime + i * 3_600_000).toISOString().replace(/[-:]/g, '').slice(0, 15);
    args.push('--forecast_time', time);
  }
  for (const model of (hours > DEFAULT_FORECAST_HOURS ? extendedModels : hourlyModels)) {
    signal?.throwIfAborted();
    const directory = await mkdtemp(join(tmpdir(), 'jumpster-'));
    let completed = false;
    try {
      report(`Starting WindNinja with ${model}.`);
      const [west, south, east, north] = bounds;
      await command(executable, [...args, '--wx_model_type', model, '--output_path', directory,
        '--fetch_elevation', join(directory, 'terrain.tif'), '--elevation_source', 'srtm',
        '--west', String(west), '--south', String(south), '--east', String(east),
        '--north', String(north)], directory, deadline, false, report, signal);
      report('WindNinja finished. Aligning output grids.');
      const { volumes, ...forecast } = await readForecast(directory, startTime, deadline, hours, exportKind, report, signal);
      if (forecast.frames.length !== hours) throw new Error(`Found ${forecast.frames.length} of ${hours} usable hours. Check column-max TIFF, geographic wind exports and forecast times.`);
      let modelWinds;
      try {
        const helper = fileURLToPath(new URL('./model-wind.py', import.meta.url));
        const timestamps = forecast.frames.map(frame => frame.time);
        const data = await command('python3', [helper, directory, ...timestamps], directory, deadline, true, null, signal);
        modelWinds = JSON.parse(data);
        const count = modelWinds.filter(Boolean).length;
        report(`Saved native 10 m model winds for ${count} of ${hours} hours.`);
      } catch (error) {
        signal?.throwIfAborted();
        report('Could not read the native 10 m model winds from the downloaded forecast.');
        console.error(error.message);
      }
      const run = validateRun({ version: 1, source: model, synthetic: false, heightFt: 20, primeTopFt: 1500,
        units: 'mph', center, ...forecast, modelWinds, volumeHours: volumes.map(Boolean) });
      if (volumes.some(volume => !volume)) report('WindNinja did not export a usable VTK and projection for every hour.');
      completed = true;
      return await onComplete(run, volumes);
    } catch (error) {
      signal?.throwIfAborted();
      if (completed) throw error;
      report(`${model} attempt failed.`);
      console.error(`Jumpster live · ${model}: ${error.message}`);
      if (error.code === 'ENOENT') throw new Error('WindNinja or a GDAL executable is missing. Check the startup requirements.');
      if (Date.now() >= deadline) break;
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }
  throw new Error('No complete live forecast was produced. See the localhost server log for HRRR and RAP diagnostics.');
}
