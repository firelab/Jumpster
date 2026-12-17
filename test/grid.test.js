import assert from 'node:assert/strict';
import test from 'node:test';
import { START, boundsFor, mercatorGridRows, uprimeColor, windColor, WIND_COLORS, validateForecastHours, formatCoordinate, parseCoordinate, validateRun } from '../public/grid.js';

test('round-trips each coordinate format, including negative-zero degrees', () => {
  for (const format of ['dd', 'ddm', 'dms']) {
    for (const value of [-114.38, -.4, 0, 179.99]) {
      assert.ok(Math.abs(value - parseCoordinate(formatCoordinate(value, format, 'lon'), format, 'lon')) < .00002);
    }
  }
  assert.equal(parseCoordinate('-0 30', 'ddm', 'lat'), -.5);
  assert.throws(() => parseCoordinate('50° 60′ N', 'ddm', 'lat'));
  assert.throws(() => parseCoordinate('50° 20′ E', 'ddm', 'lat'));
  assert.throws(() => boundsFor([179.999, 42]), /antimeridian/);
});

test('accepts missing cells and rejects wrong layout, invalid directions and duplicated times', () => {
  const a = { time: '2026-07-15T15:00:00Z', cells: [null, [12, 359, null]] };
  const run = { version: 1, synthetic: false, source: 'Imported', units: 'mph', heightFt: 20, bounds: boundsFor(START), rows: 1, cols: 2, frames: [a] };
  assert.equal(validateRun(run), run);
  assert.throws(() => validateRun({ ...run, cols: 3 }), /triple or null/);
  assert.throws(() => validateRun({ ...run, frames: [a, a] }), /increasing/);
  assert.throws(() => validateRun({ ...run, frames: [{ ...a, cells: [null, [12, 360, 2]] }] }), /triple or null/);
});

test('uses the smokejumper KMZ color stops and interpolates between them', () => {
  assert.deepEqual([0, 1, 2, 2.5, 3, 4, 5, 8].map(uprimeColor), [
    [0, 0, 255, 255], [0, 128, 128, 255], [0, 255, 0, 255], [128, 255, 0, 255],
    [255, 255, 0, 255], [255, 128, 0, 255], [255, 0, 0, 255], [255, 0, 0, 255]
  ]);
});

test('keeps north-up row order when projecting the raster to Mercator', () => {
  assert.deepEqual(mercatorGridRows(0, 80, 4), [0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 3, 3]);
});


test('uses the requested forecast length and rejects invalid hours', () => {
  assert.equal(validateForecastHours(1), 1);
  assert.equal(validateForecastHours(24), 24);
  for (const hours of [0, 1.5, 25, NaN, '12']) {
    assert.throws(() => validateForecastHours(hours), /whole number of forecast hours/);
  }
});

test('uses the default KMZ wind palette with inclusive equal-interval limits', () => {
  assert.deepEqual([10, 20, 30, 40, 50].map(speed => windColor(speed, 50)), WIND_COLORS);
  assert.equal(windColor(10.1, 50), WIND_COLORS[1]);
  assert.equal(windColor(40.1, 50), WIND_COLORS[4]);
});

test('accepts optional model wind points outside the simulation domain', () => {
  const run = {
    version: 1, synthetic: false, source: 'HRRR', units: 'mph', heightFt: 20,
    bounds: boundsFor(START), rows: 1, cols: 1,
    frames: [{ time: '2026-07-15T15:00:00Z', cells: [[12, 90, null]] }],
    modelWinds: [{ spacingMeters: 3000, points: [[-115.5, 46.5, 25, 270]] }]
  };
  assert.equal(validateRun(run), run);
  assert.throws(() => validateRun({ ...run, modelWinds: [] }), /native model winds/);
  assert.throws(() => validateRun({ ...run, modelWinds: [{ spacingMeters: 3000, points: [[400, 46.5, 25, 270]] }] }),
    /native model winds/);
});
