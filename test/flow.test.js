import assert from 'node:assert/strict';
import test from 'node:test';
import { createWindField, particleCount } from '../public/flow.js';

test('tracers move downwind and stop at missing cells and the grid boundary', () => {
  const field = createWindField({ bounds: [0, 0, 2, 1], rows: 1, cols: 2 }, [[10, 270], null]);
  const [east, north] = field.sample(.5, .5);
  assert.equal(east, 10);
  assert.ok(Math.abs(north) < 1e-8);
  assert.equal(field.sample(1.5, .5), null);
  assert.equal(field.sample(-.1, .5), null);
  assert.ok(field.hasMotion);
});

test('interpolates components across the north bearing and handles calm wind', () => {
  const grid = { bounds: [0, 0, 2, 1], rows: 1, cols: 2 };
  const moving = createWindField(grid, [[10, 350], [10, 10]]);
  const [east, north] = moving.sample(1, .5);
  assert.ok(Math.abs(east) < 1e-8);
  assert.ok(north < -9);
  assert.equal(createWindField(grid, [[0, 0], null]).hasMotion, false);
});

test('zooming in increases density up to the rendering budget', () => {
  assert.ok(particleCount(900, 600, 14) > particleCount(900, 600, 11));
  assert.equal(particleCount(900, 600, 20), 1800);
});

test('seeds particles in the intersection of visible bounds and moving wind cells', () => {
  const field = createWindField({ bounds: [0, 0, 2, 1], rows: 1, cols: 2 }, [[12, 90], null]);
  assert.equal(field.maxSpeed, 12);
  assert.equal(field.seeder([1.1, 0, 2, 1]), null);
  const seed = field.seeder([.1, .1, .2, .2]);
  const [lon, lat] = seed();
  assert.ok(lon >= .1 && lon < .2 && lat >= .1 && lat < .2);
});
