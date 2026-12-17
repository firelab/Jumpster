import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { hotspots } from './hotspots.mjs';
import { queryVolume } from './volume.mjs';
import { liveRun } from './live.mjs';
import { simulationName, saveSimulation, listSimulations, loadSimulation, deleteSimulation, runIdPattern, volumeFiles } from './runs.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const publicFiles = new Set(['/index.html', '/app.js', '/grid.js', '/flow.js', '/transect.js', '/style.css', '/windninja.ico']);
const vendor = /^\/vendor\/maplibre-gl(?:-shared|-worker)?\.(?:mjs|css)$/;
const contentTypes = {
  '.ico': 'image/x-icon', '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css'
};
const port = Number(process.env.PORT || 8080);
let activeRun = null;
let liveOutput = [];
let liveStarted = null;

function reportLive(line) {
  const message = line.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').trim().slice(0, 500);
  if (!message || liveOutput.at(-1) === message) return;
  liveOutput.push(message);
  if (liveOutput.length > 40) liveOutput.shift();
}

function json(response, status, body) {
  response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(body));
}

function localRequest(request) {
  const host = request.headers.host?.toLowerCase();
  const allowedHosts = new Set([
    `localhost:${port}`,
    `127.0.0.1:${port}`,
    ...(process.env.ALLOWED_HOSTS || '').split(',').map(value => value.trim().toLowerCase()).filter(Boolean)
  ]);
  if (!host || !allowedHosts.has(host)) return false;
  if (!request.headers.origin) return true;
  try {
    const origin = new URL(request.headers.origin);
    return ['http:', 'https:'].includes(origin.protocol) && origin.host.toLowerCase() === host;
  } catch {
    return false;
  }
}

async function handleLive(request, response) {
  if (!localRequest(request) || request.headers['content-type'] !== 'application/json') {
    return json(response, 403, { error: 'Open Jumpster on localhost to start a live run.' });
  }
  if (activeRun) return json(response, 409, { error: 'A live run is already in progress.' });
  const controller = new AbortController();
  activeRun = { controller, token: request.headers['x-jumpster-run'] };
  liveStarted = Date.now();
  liveOutput = [];
  try {
    let body = '';
    for await (const chunk of request) {
      body += chunk;
      if (body.length > 1024) return json(response, 413, { error: 'Run request is too large.' });
    }
    const { center, hours, name } = JSON.parse(body);
    const label = simulationName(name);
    const result = await liveRun(center, reportLive, hours, controller.signal, async (run, volumes) => {
      reportLive('Saving simulation and wind volumes.');
      const saved = await saveSimulation(label, run, controller.signal, volumes);
      return { ...run, name: label, savedId: saved.id };
    });
    json(response, 200, result);
  } catch (error) {
    if (controller.signal.aborted) {
      reportLive('Simulation canceled.');
      json(response, 409, { canceled: true });
    } else {
      json(response, 422, { error: error.message });
    }
  } finally {
    activeRun = null;
  }
}

async function handleLibrary(request, response) {
  if (!localRequest(request)) return json(response, 403, { error: 'Open Jumpster on localhost.' });
  const url = new URL(request.url, 'http://localhost');
  const [id, section, ...extra] = url.pathname.slice('/api/runs/'.length).split('/');
  try {
    if (request.method === 'GET' && request.url === '/api/runs') {
      return json(response, 200, await listSimulations());
    }
    if (!runIdPattern.test(id)) return json(response, 404, { error: 'Simulation not found.' });
    if (request.method === 'GET' && section === 'volume' && !extra.length) {
      const heightFt = Number(url.searchParams.get('height'));
      const hour = Number(url.searchParams.get('hour'));
      const coordinates = url.searchParams.get('transect');
      const run = JSON.parse(await loadSimulation(id));
      if (!url.searchParams.has('height') || !url.searchParams.has('hour') ||
          !Number.isInteger(hour) || hour < 0 || hour >= run.frames.length ||
          !Number.isFinite(heightFt) || heightFt < 1 || heightFt > 20000) {
        return json(response, 422, { error: 'Choose a forecast hour and a height from 1 to 20,000 ft AGL.' });
      }
      let transect;
      if (coordinates !== null) {
        const points = coordinates.split(',').map(value => value.trim() ? Number(value) : NaN);
        const [w, s, e, n] = run.bounds;
        if (points.length !== 4 || !points.every(Number.isFinite) ||
            !(points[0] >= w && points[0] <= e && points[2] >= w && points[2] <= e &&
              points[1] >= s && points[1] <= n && points[3] >= s && points[3] <= n) ||
            (points[0] === points[2] && points[1] === points[3])) {
          return json(response, 422, { error: 'Choose two distinct points inside the simulation extent.' });
        }
        transect = [points.slice(0, 2), points.slice(2)];
      }
      if (!run.volumeHours?.[hour]) return json(response, 404, { error: 'This hour has no saved VTK volume.' });
      const { vtk, projection } = volumeFiles(id, hour);
      return json(response, 200, await queryVolume(vtk, await readFile(projection, 'utf8'), run, { heightFt, transect }));
    }
    if (section !== undefined) return json(response, 404, { error: 'Simulation not found.' });
    if (request.method === 'GET') {
      const data = await loadSimulation(id);
      response.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      return response.end(data);
    }
    if (request.method === 'DELETE' && request.headers['x-jumpster-library'] === 'delete') {
      await deleteSimulation(id);
      return json(response, 200, { deleted: true });
    }
    return json(response, 405, { error: 'Unsupported library operation.' });
  } catch (error) {
    if (error.code === 'ENOENT') return json(response, 404, { error: 'Simulation not found.' });
    console.error(error.message);
    return json(response, 500, { error: 'Could not access the simulation library.' });
  }
}

createServer(async (request, response) => {
  if (request.method === 'GET' && request.url.startsWith('/api/hotspots?')) {
    if (!localRequest(request)) return json(response, 403, { error: 'Open Jumpster on localhost.' });
    const params = new URL(request.url, 'http://localhost').searchParams;
    const sensor = params.get('sensor');
    const bounds = params.get('bounds')?.split(',').map(Number);
    if (!['modis', 'viirs'].includes(sensor) || bounds?.length !== 4 || !bounds.every(Number.isFinite) ||
        bounds[0] < -180 || bounds[2] > 180 || bounds[1] < -90 || bounds[3] > 90 ||
        bounds[0] >= bounds[2] || bounds[1] >= bounds[3]) {
      return json(response, 422, { error: 'Invalid hotspot bounds or sensor.' });
    }
    try {
      return json(response, 200, await hotspots(sensor, bounds));
    } catch {
      return json(response, 502, { error: 'NASA FIRMS hotspot feed unavailable.' });
    }
  }
  if (request.url === '/api/runs' || request.url.startsWith('/api/runs/')) return handleLibrary(request, response);
  if (request.method === 'GET' && request.url === '/api/live/progress') {
    return json(response, 200, { running: Boolean(activeRun), started: liveStarted, lines: liveOutput });
  }
  if (request.method === 'DELETE' && request.url === '/api/live') {
    if (!localRequest(request)) return json(response, 403, { error: 'Cancel from the localhost app.' });
    const token = request.headers['x-jumpster-run'];
    if (!token || token !== activeRun?.token) return json(response, 409, { error: 'This run is no longer active.' });
    activeRun.controller.abort();
    return json(response, 202, { canceling: true });
  }
  if (request.method === 'POST' && request.url === '/api/live') return handleLive(request, response);
  const path = request.url === '/' ? '/index.html' : request.url?.split('?')[0];
  const file = path === '/vendor/tz-lookup.js' ? join(root, 'node_modules/tz-lookup/tz.js')
    : publicFiles.has(path) ? join(root, 'public', path)
    : vendor.test(path) ? join(root, 'node_modules/maplibre-gl/dist', path.slice(8)) : null;
  try {
    if (!file) throw new Error('Unknown path');
    const data = await readFile(file);
    response.writeHead(200, { 'Content-Type': contentTypes[extname(file)], 'X-Content-Type-Options': 'nosniff' });
    response.end(data);
  } catch {
    response.writeHead(404);
    response.end('File not found');
  }
}).listen(port, process.env.HOST || '127.0.0.1', () => console.log(`Jumpster is running on ${process.env.HOST || '127.0.0.1'}:${port}`));
