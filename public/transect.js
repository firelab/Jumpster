import { MercatorCoordinate } from '/vendor/maplibre-gl.mjs';
import { windColor } from './grid.js';

export function profileArrows({ cols, rows, vectors }) {
  const arrows = [];
  for (let row = 3; row < rows - 2; row += 5) {
    for (let col = 3; col < cols - 2; col += 6) {
      const vector = vectors[row * cols + col];
      if (vector && Math.hypot(...vector) > .05) arrows.push({ row, col, vector });
    }
  }
  return arrows;
}

// Returns line pairs in the caller's along-transect and vertical coordinates.
export function arrowLines(x, y, dx, dy) {
  if (Math.hypot(dx, dy) < 1e-8) return [];
  const tip = [x + dx, y + dy];
  return [[[x, y], tip], [tip, [tip[0] - .27 * dx - .23 * dy, tip[1] - .27 * dy + .23 * dx]],
    [tip, [tip[0] - .27 * dx + .23 * dy, tip[1] - .27 * dy - .23 * dx]]];
}

function program(gl) {
  const result = gl.createProgram();
  for (const [type, source] of [
    [gl.VERTEX_SHADER, `#version 300 es
      layout(location=0) in vec3 position;
      layout(location=1) in vec4 color;
      uniform mat4 matrix;
      out vec4 paint;
      void main() { paint = color; gl_Position = matrix * vec4(position, 1.0); }`],
    [gl.FRAGMENT_SHADER, `#version 300 es
      precision mediump float;
      in vec4 paint;
      out vec4 pixel;
      void main() { pixel = vec4(paint.rgb * paint.a, paint.a); }`]
  ]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader));
    gl.attachShader(result, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(result);
  if (!gl.getProgramParameter(result, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(result));
  return result;
}

export class TransectCurtain {
  id = 'transect-curtain';
  type = 'custom';
  renderingMode = '3d';

  onAdd(map, gl) {
    this.map = map;
    this.program = program(gl);
    this.matrix = gl.getUniformLocation(this.program, 'matrix');
    this.buffer = gl.createBuffer();
    this.vao = gl.createVertexArray();
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 28, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 28, 12);
    gl.bindVertexArray(null);
  }

  onRemove(_map, gl) {
    gl.deleteVertexArray(this.vao);
    gl.deleteBuffer(this.buffer);
    gl.deleteProgram(this.program);
  }

  setProfile(data) {
    this.data = data;
    this.ground = null;
    this.map?.triggerRepaint();
  }

  render(gl, { defaultProjectionData }) {
    if (!this.data || !this.map.getTerrain()) return;
    const ground = this.data.sites.map(site => this.map.queryTerrainElevation(site));
    if (ground.some(value => value == null)) return;
    if (!this.ground || ground.some((value, i) => Math.abs(value - this.ground[i]) > .1)) {
      this.ground = ground;
      this.upload(gl);
    }

    gl.useProgram(this.program);
    gl.uniformMatrix4fv(this.matrix, false, defaultProjectionData.mainMatrix);
    gl.bindVertexArray(this.vao);
    gl.disable(gl.CULL_FACE);
    gl.enable(gl.POLYGON_OFFSET_FILL);
    gl.polygonOffset(1, 1);
    gl.drawArrays(gl.TRIANGLES, 0, this.triangleVertices);
    gl.disable(gl.POLYGON_OFFSET_FILL);
    gl.drawArrays(gl.LINES, this.triangleVertices, this.lineVertices);
    gl.bindVertexArray(null);
  }

  upload(gl) {
    const { cols, rows, cells, vectors, heightFt, sites, distanceMiles } = this.data;
    const maximum = Math.max(0, ...cells);
    const length = distanceMiles * 1609.344, height = heightFt * .3048;
    const vertices = [];
    const vertex = (column, altitude, rgba) => {
      const position = Math.max(0, Math.min(cols - 1, column));
      const left = Math.floor(position), right = Math.min(left + 1, cols - 1), fraction = position - left;
      const lerp = (a, b) => a + (b - a) * fraction;
      const site = sites[left].map((value, i) => lerp(value, sites[right][i]));
      const point = MercatorCoordinate.fromLngLat(site, lerp(this.ground[left], this.ground[right]) + altitude);
      vertices.push(point.x, point.y, point.z, ...rgba);
    };

    cells.forEach((speed, index) => {
      if (speed === null) return;
      const row = Math.floor(index / cols), col = index % cols;
      const top = height * (1 - Math.max(0, row - .5) / (rows - 1));
      const bottom = height * (1 - Math.min(rows - 1, row + .5) / (rows - 1));
      const hex = windColor(speed, maximum);
      const rgba = [1, 3, 5].map(offset => parseInt(hex.slice(offset, offset + 2), 16) / 255);
      rgba.push(.82);
      // Split at each station so adjacent cells follow the same terrain segment.
      for (const [a, b] of [[Math.max(0, col - .5), col], [col, Math.min(cols - 1, col + .5)]]) {
        for (const [x, z] of [[a, bottom], [b, bottom], [a, top], [a, top], [b, bottom], [b, top]]) {
          vertex(x, z + .15, rgba);
        }
      }
    });
    this.triangleVertices = vertices.length / 7;

    const peak = Math.max(1, ...vectors.map(value => value ? Math.hypot(...value) : 0));
    const scale = Math.min(length / 25, height / 9) / peak;
    for (const { row, col, vector: [along, up] } of profileArrows(this.data)) {
      const origin = height * (1 - row / (rows - 1));
      const lines = arrowLines(col * length / (cols - 1), origin, along * scale, up * scale);
      for (const segment of lines) {
        for (const [x, z] of segment) vertex(x * (cols - 1) / length, z + .5, [1, 1, 1, 1]);
      }
    }
    this.lineVertices = vertices.length / 7 - this.triangleVertices;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(vertices), gl.DYNAMIC_DRAW);
  }
}
