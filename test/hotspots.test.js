import assert from 'node:assert/strict';
import test from 'node:test';
import { parseHotspots } from '../src/server/hotspots.mjs';

test('converts FIRMS latitude and longitude to map coordinates and skips missing or invalid rows', () => {
  assert.deepEqual(parseHotspots('latitude,longitude,satellite\r\n39.1,-106.4,J1\r\n,10,J1\r\n91,-40,J1\r\n0,0,J1\r\n'),
    [[-106.4, 39.1], [0, 0]]);
  assert.deepEqual(parseHotspots('latitude,longitude'), []);
  assert.throws(() => parseHotspots('<html>Unavailable</html>'), /Unexpected FIRMS/);
});
