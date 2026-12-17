import assert from 'node:assert/strict';
import test from 'node:test';
import { parseVolume } from '../src/server/volume.mjs';

function triples(values) {
  const bytes = Buffer.alloc(values.length * 24);
  values.forEach((triple, i) => triple.forEach((value, axis) => bytes.writeDoubleBE(value, i * 24 + axis * 8)));
  return bytes;
}

test('reads WindNinja binary volumes in columns-fastest order and interpolates above local ground', () => {
  const points = [], vectors = [];
  for (let layer = 0; layer < 2; layer++) {
    for (let row = 0; row < 2; row++) {
      for (let col = 0; col < 3; col++) {
        points.push([500000 + col * 30, 5000000 + row * 30, 1000 + row * 400 + col * 100 + layer * 50]);
        vectors.push([col + layer * 10, row + layer * 8, layer * 2]);
      }
    }
  }
  const file = dimensions => Buffer.concat([
    Buffer.from(`# vtk DataFile Version 3.0\nWindNinja test\nBINARY\n\nDATASET STRUCTURED_GRID\nDIMENSIONS ${dimensions}\n\nPOINTS 12 double\n`),
    triples(points), Buffer.from('\nPOINT_DATA 12\nVECTORS wind_vectors double\n'), triples(vectors)
  ]);
  for (const dimensions of ['2 3 2', '3 2 2']) {
    const volume = parseVolume(file(dimensions));
    assert.deepEqual(volume.sample(500060, 5000030, 25), [7, 5, 1]);
    assert.deepEqual(volume.sample(500000, 5000000, 50), [10, 8, 2]);
    assert.equal(volume.sample(500060, 5000030, 51), null);
    assert.equal(volume.sample(499980, 5000000, 20), null);
  }
  assert.throws(() => parseVolume(file('3 2 2').subarray(0, -1)), /Incomplete/);
});
