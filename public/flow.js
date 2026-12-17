import { WIND_COLORS, windColor } from './grid.js';

const radians = Math.PI / 180;
const metersPerDegree = 111195;
const mphToMetersPerSecond = .44704;
const playbackRate = 40;

export function particleCount(width, height, zoom) {
  const base = Math.max(100, Math.min(600, width * height / 1250));
  return Math.min(1800, Math.round(base * 1.45 ** Math.max(0, zoom - 11)));
}

export function createWindField({ bounds, rows, cols }, cells) {
  const [west, south, east, north] = bounds;
  const dx = (east - west) / cols, dy = (north - south) / rows;
  const components = cells.map(cell => {
    if (!cell) return null;
    const angle = cell[1] * radians;
    return [-cell[0] * Math.sin(angle), -cell[0] * Math.cos(angle)];
  });
  const moving = [];
  let maxSpeed = 0;
  cells.forEach((cell, index) => {
    if (cell && cell[0] > .05) {
      moving.push(index);
      maxSpeed = Math.max(maxSpeed, cell[0]);
    }
  });

  function sample(lon, lat) {
    if (lon < west || lon >= east || lat <= south || lat > north) return null;
    const x = (lon - west) / dx, y = (north - lat) / dy;
    const nearest = components[Math.floor(y) * cols + Math.floor(x)];
    if (!nearest) return null;

    // Blend the wind components, so directions on either side of north interpolate correctly.
    const col = Math.max(0, Math.min(cols - 1, x - .5));
    const row = Math.max(0, Math.min(rows - 1, y - .5));
    const left = Math.floor(col), top = Math.floor(row);
    const right = Math.min(left + 1, cols - 1), bottom = Math.min(top + 1, rows - 1);
    const a = components[top * cols + left], b = components[top * cols + right];
    const c = components[bottom * cols + left], d = components[bottom * cols + right];
    if (!a || !b || !c || !d) return nearest;
    const f = col - left, g = row - top;
    return a.map((value, i) => (value * (1 - f) + b[i] * f) * (1 - g) + (c[i] * (1 - f) + d[i] * f) * g);
  }

  function seeder([viewWest, viewSouth, viewEast, viewNorth]) {
    const left = Math.max(west, viewWest), right = Math.min(east, viewEast);
    const bottom = Math.max(south, viewSouth), top = Math.min(north, viewNorth);
    if (left >= right || bottom >= top) return null;
    const candidates = moving.filter(index => {
      const x = west + index % cols * dx, y = north - Math.floor(index / cols) * dy;
      return x < right && x + dx > left && y > bottom && y - dy < top;
    });
    if (!candidates.length) return null;
    return () => {
      const index = candidates[Math.floor(Math.random() * candidates.length)];
      const x = west + index % cols * dx, y = north - Math.floor(index / cols) * dy;
      const minX = Math.max(left, x), minY = Math.max(bottom, y - dy);
      return [minX + Math.random() * (Math.min(right, x + dx) - minX),
        minY + Math.random() * (Math.min(top, y) - minY)];
    };
  }

  return { sample, seeder, maxSpeed, hasMotion: moving.length > 0 };
}

export class FlowTracer {
  constructor(canvas, map) {
    this.canvas = canvas;
    this.map = map;
    this.context = canvas.getContext('2d');
    this.particles = [];
    this.animate = this.animate.bind(this);
    map.on('move', () => this.clear());
    map.on('moveend', () => this.updateViewport());
  }

  setField(grid, cells) {
    if (this.grid === grid && this.cells === cells) return;
    this.grid = grid;
    this.cells = cells;
    cancelAnimationFrame(this.frame);
    this.frame = undefined;
    this.previousTime = undefined;
    this.particles = [];
    this.clear();
    this.field = grid ? createWindField(grid, cells) : null;
    this.canvas.hidden = !this.field?.hasMotion;
    this.updateViewport();
    if (!this.canvas.hidden) this.frame = requestAnimationFrame(this.animate);
  }

  updateViewport() {
    if (!this.field?.hasMotion) {
      this.seed = null;
      return;
    }
    const bounds = this.map.getBounds();
    this.seed = this.field.seeder([bounds.getWest(), bounds.getSouth(), bounds.getEast(), bounds.getNorth()]);
    this.particles.length = 0;
    this.clear();
  }

  clear() {
    if (!this.canvas.hidden) this.context.clearRect(0, 0, this.canvas.width, this.canvas.height);
  }

  animate(time) {
    const { canvas, context, field } = this;
    const { clientWidth: width, clientHeight: height } = canvas;
    const scale = Math.min(window.devicePixelRatio || 1, 2);
    const pixelWidth = Math.round(width * scale), pixelHeight = Math.round(height * scale);
    if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
      canvas.width = pixelWidth;
      canvas.height = pixelHeight;
    }
    const dt = Math.min((time - (this.previousTime ?? time)) / 1000, .04);
    this.previousTime = time;
    const count = this.seed ? particleCount(width, height, this.map.getZoom()) : 0;
    if (this.particles.length > count) this.particles.length = count;

    context.setTransform(scale, 0, 0, scale, 0, 0);
    context.globalCompositeOperation = 'destination-out';
    context.fillStyle = `rgba(0, 0, 0, ${1 - Math.exp(-dt * 4)})`;
    context.fillRect(0, 0, width, height);
    context.globalCompositeOperation = 'source-over';
    const paths = new Map(WIND_COLORS.map(color => [color, new Path2D()]));
    for (let i = 0; i < count; i++) {
      const particle = this.particles[i];
      const wind = particle && field.sample(particle.lon, particle.lat);
      const speed = wind ? Math.hypot(...wind) : 0;
      if (speed < .05 || particle.age >= particle.life) {
        this.particles[i] = this.seedParticle();
        continue;
      }
      const { lon, lat } = particle;
      const distance = dt * playbackRate * mphToMetersPerSecond / metersPerDegree;
      const nextLon = lon + wind[0] * distance / Math.cos(lat * radians);
      const nextLat = lat + wind[1] * distance;
      if (!field.sample(nextLon, nextLat)) {
        this.particles[i] = this.seedParticle();
        continue;
      }
      const start = this.map.project([lon, lat]);
      const end = this.map.project([nextLon, nextLat]);
      const path = paths.get(windColor(speed, field.maxSpeed));
      path.moveTo(start.x, start.y);
      path.lineTo(end.x, end.y);
      particle.lon = nextLon;
      particle.lat = nextLat;
      particle.age += dt;
    }
    context.lineCap = 'round';
    context.lineWidth = 2.7;
    context.strokeStyle = '#142d3c9c';
    for (const path of paths.values()) context.stroke(path);
    context.lineWidth = 1.5;
    for (const [color, path] of paths) {
      context.strokeStyle = color;
      context.stroke(path);
    }
    this.frame = requestAnimationFrame(this.animate);
  }

  seedParticle() {
    const [lon, lat] = this.seed();
    return { lon, lat, age: 0, life: .9 + Math.random() * 1.9 };
  }
}
