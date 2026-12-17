import { randomUUID } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const library = resolve(process.env.JUMPSTER_RUNS_DIR || fileURLToPath(new URL('../../.jumpster-runs', import.meta.url)));
export const runIdPattern = /^[0-9a-f-]{36}$/;

export function simulationName(input) {
  if (typeof input !== 'string' || !input.trim() || input.trim().length > 100) {
    throw new Error('Enter a simulation name from 1 to 100 characters.');
  }
  return input.trim();
}

export async function saveSimulation(name, run, signal, volumes = []) {
  await mkdir(library, { recursive: true });
  const staging = await mkdtemp(join(library, '.pending-'));
  const id = randomUUID();
  const saved = { id, name, savedAt: new Date().toISOString(), source: run.source, hours: run.frames.length };
  try {
    await writeFile(join(staging, 'run.json'), JSON.stringify({ ...run, name }), { signal });
    await writeFile(join(staging, 'summary.json'), JSON.stringify(saved), { signal });
    for (const [hour, volume] of volumes.entries()) {
      if (!volume) continue;
      signal.throwIfAborted();
      await copyFile(volume.vtk, join(staging, `wind-${hour}.vtk`));
      await copyFile(volume.projection, join(staging, `wind-${hour}.prj`));
    }
    signal.throwIfAborted();
    await rename(staging, join(library, id));
    if (signal.aborted) {
      await deleteSimulation(id);
      signal.throwIfAborted();
    }
    return saved;
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

export async function listSimulations() {
  const paths = await readdir(library, { withFileTypes: true }).catch(error => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  const entries = await Promise.all(paths.filter(entry => entry.isDirectory() && runIdPattern.test(entry.name))
    .map(async entry => {
      try {
        return JSON.parse(await readFile(join(library, entry.name, 'summary.json'), 'utf8'));
      } catch (error) {
        if (error.code === 'ENOENT') return null;
        throw error;
      }
    }));
  return entries.filter(Boolean).sort((a, b) => b.savedAt.localeCompare(a.savedAt));
}

export function loadSimulation(id) {
  return readFile(join(library, id, 'run.json'), 'utf8');
}

export function deleteSimulation(id) {
  return rm(join(library, id), { recursive: true, force: false });
}

export function volumeFiles(id, hour) {
  const base = join(library, id, `wind-${hour}`);
  return { vtk: base + '.vtk', projection: base + '.prj' };
}
