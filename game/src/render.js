// EMBER VALE — Dusk Courier: scene renderer (Canvas 2D).
// Chase / cockpit views over a dusk coastal valley: patchwork terrain,
// river, town lights, glowing ring course, cargo targets, runway.
// Stateless and deterministic: everything derives from `state` and hash01.

import {
  COURSE,
  valleyCenter,
  terrainHeight,
  hash01,
  groundKind,
  riverCenter,
} from './world.js';

// helpers

const DEG = Math.PI / 180;

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function wrap01(v) {
  return v - Math.floor(v);
}

function rgba(c, a) {
  return 'rgba(' + (c[0] | 0) + ',' + (c[1] | 0) + ',' + (c[2] | 0) + ',' + a + ')';
}

function mix(c1, c2, t) {
  return [
    lerp(c1[0], c2[0], t),
    lerp(c1[1], c2[1], t),
    lerp(c1[2], c2[2], t),
  ];
}

function shade(c, f) {
  return [clamp(c[0] * f, 0, 255), clamp(c[1] * f, 0, 255), clamp(c[2] * f, 0, 255)];
}

const PAL = {
  indigo: [24, 22, 62],
  violet: [74, 42, 104],
  magenta: [168, 62, 110],
  ember: [242, 118, 58],
  amber: [255, 176, 72],
  gold: [255, 214, 120],
  cream: [246, 231, 199],
  red: [196, 52, 44],
  teal: [64, 224, 208],
  ink: [16, 14, 30],
};

function hash2(a, b) {
  let v = 0;
  try {
    v = hash01(Math.round(a * 64), Math.round(b * 64));
  } catch (e) {
    v = 0;
  }
  if (!Number.isFinite(v)) return 0.5;
  return wrap01(Math.abs(v));
}

function safeCall(fn, arg, fallback) {
  try {
    const v = fn(arg);
    return Number.isFinite(v) ? v : fallback;
  } catch (e) {
    return fallback;
  }
}

function valleyX(z) {
  return safeCall(valleyCenter, z, 0);
}

function riverX(z) {
  return safeCall(riverCenter, z, valleyX(z) - 60);
}

function groundY(x, z) {
  try {
    const v = terrainHeight(x, z);
    return Number.isFinite(v) ? v : 0;
  } catch (e) {
    return 0;
  }
}

function kindAt(x, z) {
  try {
    const k = groundKind(x, z);
    return typeof k === 'string' ? k.toLowerCase() : '';
  } catch (e) {
    return '';
  }
}

// terrainHeight/groundKind run fractal noise (~10 us a call) and the
const heightCache = new Map();
const kindCache = new Map();
const CACHE_CELL = 24;

function cacheKey(x, z) {
  return Math.round(x / CACHE_CELL) * 8192 + Math.round(z / CACHE_CELL) + 1024;
}

function cachedGroundY(x, z) {
  const key = cacheKey(x, z);
  let v = heightCache.get(key);
  if (v === undefined) {
    if (heightCache.size > 70000) heightCache.clear();
    v = groundY(Math.round(x / CACHE_CELL) * CACHE_CELL,
      Math.round(z / CACHE_CELL) * CACHE_CELL);
    heightCache.set(key, v);
  }
  return v;
}

function cachedKindAt(x, z) {
  const key = cacheKey(x, z);
  let v = kindCache.get(key);
  if (v === undefined) {
    if (kindCache.size > 70000) kindCache.clear();
    v = kindAt(Math.round(x / CACHE_CELL) * CACHE_CELL,
      Math.round(z / CACHE_CELL) * CACHE_CELL);
    kindCache.set(key, v);
  }
  return v;
}

// course data

function courseRings() {
  if (!COURSE) return [];
  const r = COURSE.rings || COURSE.courseRings || [];
  return Array.isArray(r) ? r : [];
}

function courseDrops() {
  if (!COURSE) return [];
  const d = COURSE.drops || COURSE.dropTargets || COURSE.targets || [];
  return Array.isArray(d) ? d : [];
}

function ringRadius(ring) {
  return ring.r || ring.radius || 17;
}

function runwaySpec() {
  const rw = (COURSE && COURSE.runway) || {};
  const rings = courseRings();
  const endZ = (COURSE && (COURSE.length || COURSE.finishZ || COURSE.endZ)) ||
    (rings.length ? rings[rings.length - 1].z + 900 : 5200);
  const thresholdZ = Number.isFinite(rw.z) ? rw.z : endZ;
  const length = rw.length || 460;
  return {
    x: Number.isFinite(rw.x) ? rw.x : valleyX(thresholdZ),
    z: thresholdZ + length / 2,
    length,
    width: rw.width || 36,
    y: Number.isFinite(rw.y) ? rw.y : null,
  };
}

// camera

const cam = {
  x: 0, y: 120, z: 0,
  sinH: 0, cosH: 1,
  focal: 600,
  horizonY: 220,
  W: 1280, H: 480,
  headingDeg: 0,
  rollRad: 0,
  pitchDeg: 0,
  cockpit: false,
};

function setupCamera(W, H, state) {
  const p = state.plane;
  const headingDeg = p.heading || 0;
  const hRad = headingDeg * DEG;
  cam.W = W;
  cam.H = H;
  cam.focal = H * 1.15;
  cam.headingDeg = headingDeg;
  cam.sinH = Math.sin(hRad);
  cam.cosH = Math.cos(hRad);
  cam.rollRad = clamp(p.roll || 0, -70, 70) * DEG;
  cam.pitchDeg = clamp(p.pitch || 0, -45, 45);
  cam.cockpit = state.camera === 'cockpit';

  if (cam.cockpit) {
    cam.x = p.x + cam.sinH * 1.2;
    cam.y = p.y + 1.1;
    cam.z = p.z + cam.cosH * 1.2;
    cam.horizonY = H * 0.47 + cam.pitchDeg * H * 0.006;
  } else {
    // Chase: ~16 m behind, a little above and a touch to starboard, so
    const back = 16;
    const side = 1.7;
    cam.x = p.x - cam.sinH * back + cam.cosH * side;
    cam.y = p.y + 3.0;
    cam.z = p.z - cam.cosH * back - cam.sinH * side;
    cam.horizonY = H * 0.42 + cam.pitchDeg * H * 0.005;
  }
}

function projectPoint(wx, wy, wz) {
  const dx = wx - cam.x;
  const dy = wy - cam.y;
  const dz = wz - cam.z;
  const depth = dx * cam.sinH + dz * cam.cosH;
  if (depth < 1.5) return null;
  const lateral = dx * cam.cosH - dz * cam.sinH;
  return {
    x: cam.W / 2 + (cam.focal * lateral) / depth,
    y: cam.horizonY - (cam.focal * dy) / depth,
    depth,
    scale: cam.focal / depth,
  };
}

function groundPointAt(depth, lateral) {
  const wx = cam.x + cam.sinH * depth + cam.cosH * lateral;
  const wz = cam.z + cam.cosH * depth - cam.sinH * lateral;
  return { x: wx, z: wz, y: cachedGroundY(wx, wz) };
}

function poly(ctx, pts) { ctx.beginPath();
  ctx.moveTo(pts[0].x, pts[0].y);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y); ctx.closePath();
}

function ellipse(ctx, x, y, rx, ry) { ctx.beginPath();
  ctx.ellipse(x, y, Math.max(rx, 0.1), Math.max(ry, 0.1), 0, 0, Math.PI * 2);
}

function glowDot(ctx, x, y, r, color, alpha) {
  const g = ctx.createRadialGradient(x, y, 0, x, y, r);
  g.addColorStop(0, rgba(color, alpha));
  g.addColorStop(0.35, rgba(color, alpha * 0.45));
  g.addColorStop(1, rgba(color, 0));
  ctx.fillStyle = g; ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
}

// sky

function sunScreenPos(state) {
  const rel = Math.sin((cam.headingDeg + 24) * DEG);
  return {
    x: cam.W * (0.37 - rel * 0.42),
    y: cam.horizonY - cam.H * 0.145,
  };
}

function drawSky(ctx, W, H, state) {
  const horizon = cam.horizonY;
  const g = ctx.createLinearGradient(0, 0, 0, Math.max(horizon + H * 0.12, 1));
  g.addColorStop(0, '#17153f');
  g.addColorStop(0.34, '#3c2566');
  g.addColorStop(0.58, '#7c3268');
  g.addColorStop(0.78, '#c6535e');
  g.addColorStop(0.92, '#f07c46');
  g.addColorStop(1, '#ffb35c');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);

  const t = state.t || 0;
  for (let i = 0; i < 200; i++) {
    const hx = hash2(i * 3.7, 11.3);
    const hy = hash2(i * 7.1, 4.9);
    const y = hy * H * 0.34;
    const fade = 1 - y / (H * 0.36);
    const tw = 0.55 + 0.45 * Math.sin(t * 1.7 + i * 2.39);
    const a = 0.75 * fade * tw;
    if (a < 0.04) continue;
    const x = wrap01(hx - cam.headingDeg / 720) * W;
    ctx.fillStyle = 'rgba(235,238,255,' + a.toFixed(3) + ')';
    const r = hash2(i, 99.1) > 0.88 ? 1.7 : 1.05; ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
  }

  const sun = sunScreenPos(state);
  if (sun.x > -W * 0.35 && sun.x < W * 1.35) {
    glowDot(ctx, sun.x, sun.y, H * 0.72, PAL.ember, 0.62);
    glowDot(ctx, sun.x, sun.y, H * 0.34, PAL.amber, 0.78);
    const discR = H * 0.062;
    const dg = ctx.createRadialGradient(sun.x, sun.y, 0, sun.x, sun.y, discR);
    dg.addColorStop(0, '#fff3cf');
    dg.addColorStop(0.72, '#ffd98a');
    dg.addColorStop(1, '#ff9e4f');
    ctx.fillStyle = dg; ctx.beginPath();
    ctx.arc(sun.x, sun.y, discR, 0, Math.PI * 2); ctx.fill();
    ctx.save();
    ctx.translate(sun.x, horizon);
    ctx.scale(1, 0.16);
    glowDot(ctx, 0, 0, H * 0.34, PAL.amber, 0.2);
    ctx.restore();
  }
}

function drawClouds(ctx, W, H, state) {
  const t = state.t || 0;
  for (let layer = 0; layer < 2; layer++) {
    const count = layer === 0 ? 11 : 9;
    for (let i = 0; i < count; i++) {
      const seed = layer * 57 + i * 13.73;
      const drift = t * (layer === 0 ? 0.0016 : 0.0032) * (0.6 + hash2(seed, 2));
      const u = wrap01(hash2(seed, 1.7) * 1.3 - cam.headingDeg / 540 - drift);
      const cx = (u - 0.15) * W;
      const cy = H * (layer === 0
        ? 0.07 + hash2(seed, 3.1) * 0.17
        : 0.2 + hash2(seed, 3.1) * 0.19);
      const s = W * (layer === 0 ? 0.05 : 0.075) * (0.7 + hash2(seed, 5.5) * 0.9);
      const puffs = 5;
      for (let k = 0; k < puffs; k++) {
        const px = cx + (k - (puffs - 1) / 2) * s * 0.52;
        const py = cy + Math.sin(k * 1.9 + seed) * s * 0.09;
        const prx = s * (0.55 - Math.abs(k - 2) * 0.09);
        const pry = prx * 0.3;
        ctx.fillStyle = layer === 0
          ? 'rgba(226,120,140,0.20)'
          : 'rgba(255,158,88,0.24)';
        ellipse(ctx, px, py + pry * 0.55, prx, pry); ctx.fill();
        ctx.fillStyle = layer === 0
          ? 'rgba(96,60,132,0.30)'
          : 'rgba(122,64,116,0.33)';
        ellipse(ctx, px, py, prx, pry); ctx.fill();
        ctx.fillStyle = 'rgba(255,205,140,0.30)';
        ellipse(ctx, px - prx * 0.18, py + pry * 0.42, prx * 0.72, pry * 0.5); ctx.fill();
      }
    }
  }
}

function ridgeHeight(u, seed, amp) {
  const a = Math.sin(u * 9.1 + seed) * 0.42;
  const b = Math.sin(u * 23.7 + seed * 2.3) * 0.26;
  const c = Math.sin(u * 51.3 + seed * 4.1) * 0.13;
  const peak = Math.pow(Math.abs(Math.sin(u * 6.3 + seed * 1.7)), 3) * 0.55;
  return amp * (0.55 + a + b + c + peak);
}

function drawMountains(ctx, W, H, state) {
  const horizon = cam.horizonY;
  const layers = [
    { amp: H * 0.27, base: horizon + H * 0.004, color: 'rgba(146,86,136,0.55)', seed: 8.3, par: 0.006 },
    { amp: H * 0.21, base: horizon + H * 0.012, color: 'rgba(96,58,118,0.78)', seed: 2.1, par: 0.012 },
    { amp: H * 0.145, base: horizon + H * 0.03, color: 'rgba(66,42,96,0.92)', seed: 5.7, par: 0.026 },
  ];
  for (const L of layers) {
    const off = cam.headingDeg * L.par + (state.plane.z || 0) * 0.00012;
    const steps = 72;
    const ys = drawMountains.ys || (drawMountains.ys = new Float64Array(steps + 1));
    for (let i = 0; i <= steps; i++) {
      ys[i] = L.base - ridgeHeight(i / steps + off, L.seed, L.amp);
    } ctx.beginPath();
    ctx.moveTo(-4, L.base + 4);
    for (let i = 0; i <= steps; i++) {
      ctx.lineTo((i / steps) * (W + 8) - 4, ys[i]);
    }
    ctx.lineTo(W + 4, L.base + 4); ctx.closePath();
    ctx.fillStyle = L.color;
    ctx.fill(); ctx.beginPath();
    for (let i = 0; i <= steps; i++) {
      const x = (i / steps) * (W + 8) - 4;
      if (i === 0) ctx.moveTo(x, ys[i]);
      else ctx.lineTo(x, ys[i]);
    }
    ctx.strokeStyle = 'rgba(255,166,96,0.35)';
    ctx.lineWidth = 1.4; ctx.stroke();
  }
  for (let k = 0; k < 3; k++) {
    const hy = horizon - H * (0.02 + k * 0.045);
    const hg = ctx.createLinearGradient(0, hy - H * 0.03, 0, hy + H * 0.03);
    hg.addColorStop(0, 'rgba(255,170,110,0)');
    hg.addColorStop(0.5, 'rgba(255,170,110,' + (0.13 - k * 0.035) + ')');
    hg.addColorStop(1, 'rgba(255,170,110,0)');
    ctx.fillStyle = hg; ctx.fillRect(0, hy - H * 0.03, W, H * 0.06);
  }
}

function drawBirds(ctx, W, H, state) {
  const t = state.t || 0;
  for (let flock = 0; flock < 2; flock++) {
    const speed = flock === 0 ? 0.011 : 0.007;
    const baseU = wrap01(hash2(flock * 31, 8.8) + t * speed - cam.headingDeg / 900);
    const bx = (baseU - 0.1) * W * 1.15;
    const by = H * (flock === 0 ? 0.19 : 0.28) + Math.sin(t * 0.5 + flock * 3) * 6;
    const n = flock === 0 ? 7 : 5;
    ctx.strokeStyle = 'rgba(28,20,48,0.75)';
    ctx.lineWidth = 1.6;
    ctx.lineCap = 'round';
    for (let i = 0; i < n; i++) {
      const side = i % 2 === 0 ? 1 : -1;
      const rank = Math.ceil(i / 2);
      const x = bx - rank * 17 + hash2(i, flock) * 5;
      const y = by + side * rank * 7 + Math.sin(t * 2 + i) * 2;
      const s = 5.5 - rank * 0.45;
      const flap = Math.sin(t * 7 + i * 1.7) * s * 0.55; ctx.beginPath();
      ctx.moveTo(x - s, y - flap);
      ctx.quadraticCurveTo(x - s * 0.3, y + s * 0.28, x, y);
      ctx.quadraticCurveTo(x + s * 0.3, y + s * 0.28, x + s, y - flap); ctx.stroke();
    }
  }
}

// terrain

const FIELD_COLORS = [
  [196, 140, 62],
  [150, 128, 54],
  [92, 118, 58],
  [64, 104, 62],
  [164, 92, 52],
  [122, 96, 58],
  [74, 116, 84],
  [178, 116, 66],
];

function groundColor(kind, wx, wz, wy, depth, slope) {
  // Patchwork cell identity: fields change on a coarse world grid so the
  const cellX = Math.floor(wx / 130);
  const cellZ = Math.floor(wz / 130);
  const h = hash2(cellX * 1.37, cellZ * 2.91);
  const grain = (0.9 + ((h * 7.31) % 1) * 0.2) * (0.94 + hash2(Math.floor(wx / 43) * 3.1, Math.floor(wz / 43) * 1.7) * 0.12);
  let r;
  let g;
  let b;
  const setMix = (c1, c2, t) => {
    r = lerp(c1[0], c2[0], t);
    g = lerp(c1[1], c2[1], t);
    b = lerp(c1[2], c2[2], t);
  };
  if (kind === 'water') {
    setMix([34, 58, 102], [232, 128, 70], 0.1 + h * 0.15);
  } else if (kind === 'sand') {
    r = 206; g = 164; b = 112;
  } else if (kind === 'forest') {
    setMix([26, 62, 58], [44, 88, 66], h);
  } else if (kind === 'town') {
    setMix([104, 78, 72], [132, 96, 78], h);
  } else if (kind === 'rock') {
    setMix([92, 72, 92], [128, 98, 104], h);
  } else if (kind === 'meadow') {
    setMix([78, 116, 62], [126, 138, 66], h);
  } else if (kind === 'field') {
    const c = FIELD_COLORS[Math.floor(h * FIELD_COLORS.length) % FIELD_COLORS.length];
    r = c[0]; g = c[1]; b = c[2];
  } else if (wy > 210) {
    setMix([104, 82, 104], [150, 122, 128], h);
  } else if (wy > 120) {
    setMix([52, 84, 66], [84, 104, 70], h);
  } else {
    const c = FIELD_COLORS[Math.floor(h * FIELD_COLORS.length) % FIELD_COLORS.length];
    r = c[0]; g = c[1]; b = c[2];
  }
  const lift = clamp(0.82 + wy / 420, 0.82, 1.22) * grain * clamp(1 + (slope || 0), 0.74, 1.3);
  r *= lift; g *= lift; b *= lift;
  const haze = clamp((depth - 350) / 2600, 0, 0.78);
  r = lerp(r, 128, haze);
  g = lerp(g, 82, haze);
  b = lerp(b, 118, haze);
  return 'rgb(' + (clamp(r, 0, 255) | 0) + ',' + (clamp(g, 0, 255) | 0) + ',' +
    (clamp(b, 0, 255) | 0) + ')';
}

const TERRAIN_ROWS = 52;
const TERRAIN_COLS = 26;
const terrainGrid = {
  wx: new Float64Array((TERRAIN_ROWS + 1) * (TERRAIN_COLS + 1)),
  wz: new Float64Array((TERRAIN_ROWS + 1) * (TERRAIN_COLS + 1)),
  wy: new Float64Array((TERRAIN_ROWS + 1) * (TERRAIN_COLS + 1)),
  sx: new Float64Array((TERRAIN_ROWS + 1) * (TERRAIN_COLS + 1)),
  sy: new Float64Array((TERRAIN_ROWS + 1) * (TERRAIN_COLS + 1)),
};

function drawTerrain(ctx, W, H, state) {
  // Distant-ground apron: closes the sky gap between ridge bases and the
  // terrain's far edge (the orange band on banked shots).
  const ag = ctx.createLinearGradient(0, cam.horizonY - H * 0.02, 0, H);
  ag.addColorStop(0, '#7d5472'); ag.addColorStop(0.3, '#5e4460'); ag.addColorStop(1, '#46334a');
  ctx.fillStyle = ag;
  ctx.fillRect(-W * 0.1, cam.horizonY - H * 0.015, W * 1.2, H);
  const rows = TERRAIN_ROWS;
  const cols = TERRAIN_COLS;
  const stride = cols + 1;
  const G = terrainGrid;
  let depth = 7;
  for (let i = 0; i <= rows; i++) {
    const halfW = depth * (W * 0.62) / cam.focal + 30;
    for (let j = 0; j <= cols; j++) {
      const lat = -halfW + (2 * halfW * j) / cols;
      const wx = cam.x + cam.sinH * depth + cam.cosH * lat;
      const wz = cam.z + cam.cosH * depth - cam.sinH * lat;
      const wy = cachedGroundY(wx, wz);
      const idx = i * stride + j;
      G.wx[idx] = wx;
      G.wz[idx] = wz;
      G.wy[idx] = wy;
      G.sx[idx] = W / 2 + (cam.focal * lat) / depth;
      G.sy[idx] = cam.horizonY - (cam.focal * (wy - cam.y)) / depth;
    }
    depth *= 1.122;
  }
  depth = 7 * Math.pow(1.122, rows - 1);
  for (let i = rows - 1; i >= 0; i--) {
    const rowDepth = 7 * Math.pow(1.122, i);
    for (let j = 0; j < cols; j++) {
      const a = i * stride + j;
      const b = a + 1;
      const c2 = a + stride + 1;
      const e = a + stride;
      const cx = (G.wx[a] + G.wx[c2]) / 2;
      const cz = (G.wz[a] + G.wz[c2]) / 2;
      const cy = (G.wy[a] + G.wy[c2]) / 2;
      ctx.fillStyle = groundColor(cachedKindAt(cx, cz), cx, cz, cy, rowDepth,
        ((G.wy[b] + G.wy[c2]) - (G.wy[a] + G.wy[e])) * 0.0035 + ((G.wy[e] + G.wy[c2]) - (G.wy[a] + G.wy[b])) * 0.0016); ctx.beginPath();
      ctx.moveTo(G.sx[a], G.sy[a]);
      ctx.lineTo(G.sx[b], G.sy[b]);
      ctx.lineTo(G.sx[c2], G.sy[c2]);
      ctx.lineTo(G.sx[e], G.sy[e]); ctx.closePath(); ctx.fill();
      ctx.strokeStyle = ctx.fillStyle;
      ctx.lineWidth = 1; ctx.stroke();
      if (rowDepth < 1150 && Math.abs(G.sy[e] - G.sy[a]) > 6) {
        const hh = hash2(Math.floor(cx / 130) * 1.37, Math.floor(cz / 130) * 2.91);
        ctx.strokeStyle = hh > 0.5 ? 'rgba(255,224,168,0.14)' : 'rgba(28,42,34,0.17)';
        ctx.lineWidth = 1;
        for (let k = 1; k < 4; k++) {
          const f = k / 4; ctx.beginPath();
          if (hh < 0.5) {
            ctx.moveTo(lerp(G.sx[a], G.sx[e], f), lerp(G.sy[a], G.sy[e], f));
            ctx.lineTo(lerp(G.sx[b], G.sx[c2], f), lerp(G.sy[b], G.sy[c2], f));
          } else {
            ctx.moveTo(lerp(G.sx[a], G.sx[b], f), lerp(G.sy[a], G.sy[b], f));
            ctx.lineTo(lerp(G.sx[e], G.sx[c2], f), lerp(G.sy[e], G.sy[c2], f));
          } ctx.stroke();
        }
        if (hh > 0.6) {
          ctx.strokeStyle = 'rgba(26,52,44,0.55)';
          ctx.lineWidth = clamp(150 / rowDepth, 1, 3.2);
          ctx.beginPath(); ctx.moveTo(G.sx[a], G.sy[a]); ctx.lineTo(G.sx[b], G.sy[b]); ctx.stroke();
        }
      }
    }
    depth /= 1.122;
  }
}

function drawRibbon(ctx, centerFn, halfWidth, colorFn, zFrom, zTo, step) {
  const ptsL = [];
  const ptsR = [];
  for (let z = zFrom; z <= zTo; z += step) {
    const cx = centerFn(z);
    const y = cachedGroundY(cx, z) + 0.6;
    const l = projectPoint(cx - halfWidth, y, z);
    const r = projectPoint(cx + halfWidth, y, z);
    if (!l || !r) continue;
    if (l.depth > 3400) continue;
    ptsL.push(l);
    ptsR.push(r);
  }
  if (ptsL.length < 2) return;
  for (let i = 0; i < ptsL.length - 1; i++) {
    ctx.fillStyle = colorFn(i, ptsL[i].depth); ctx.beginPath();
    ctx.moveTo(ptsL[i].x, ptsL[i].y);
    ctx.lineTo(ptsR[i].x, ptsR[i].y);
    ctx.lineTo(ptsR[i + 1].x, ptsR[i + 1].y);
    ctx.lineTo(ptsL[i + 1].x, ptsL[i + 1].y); ctx.closePath(); ctx.fill();
  }
}

function drawRiver(ctx, W, H, state) {
  const z0 = Math.floor((cam.z - 80) / 40) * 40;
  drawRibbon(ctx, riverX, 26, (i, depth) => {
    const haze = clamp((depth - 350) / 2600, 0, 0.7);
    return rgba(mix([52, 58, 66], [140, 92, 124], haze), 0.95);
  }, z0, z0 + 3000, 40);
  drawRibbon(ctx, riverX, 20, (i, depth) => {
    const glint = hash2(i * 3.1, Math.floor((state.t || 0) * 2));
    const base = mix([30, 54, 108], [246, 140, 72], 0.05 + glint * 0.13);
    const haze = clamp((depth - 350) / 2600, 0, 0.7);
    return rgba(mix(base, [140, 92, 124], haze), 0.96);
  }, z0, z0 + 3000, 40);
  ctx.strokeStyle = 'rgba(255,222,160,0.8)';
  ctx.lineWidth = 2;
  for (let i = 0; i < 72; i++) {
    const z = z0 + i * 62 + hash2(i, 7.7) * 40;
    const cx = riverX(z) + (hash2(i, 3.3) - 0.5) * 18;
    const p = projectPoint(cx, cachedGroundY(cx, z) + 0.9, z);
    if (!p || p.depth > 1600) continue;
    const len = clamp(p.scale * 9, 2, 34); ctx.beginPath();
    ctx.moveTo(p.x - len / 2, p.y);
    ctx.lineTo(p.x + len / 2, p.y); ctx.stroke();
  }
}

function drawRoadAndRail(ctx, W, H, state) {
  const z0 = Math.floor((cam.z - 80) / 40) * 40;
  drawRibbon(ctx, (z) => valleyX(z) + 58, 4.2, (i, depth) => {
    const haze = clamp((depth - 350) / 2600, 0, 0.7);
    return rgba(mix([52, 46, 58], [128, 82, 118], haze), 0.95);
  }, z0, z0 + 2800, 40);
  for (let i = 0; i < 60; i++) {
    const z = z0 + i * 46;
    const cx = valleyX(z) + 58;
    const p = projectPoint(cx, cachedGroundY(cx, z) + 0.8, z);
    if (!p || p.depth > 1500) continue;
    ctx.fillStyle = 'rgba(255,226,170,0.75)';
    ctx.fillRect(p.x - Math.max(p.scale * 0.35, 0.6), p.y - 0.7,
      Math.max(p.scale * 0.7, 1.2), 1.4);
  }
  const t = state.t || 0;
  for (let i = 0; i < 5; i++) {
    const z = z0 + wrap01(hash2(i, 21) + t * 0.004 * (i % 2 ? 1 : -1)) * 2200;
    const cx = valleyX(z) + 58 + (i % 2 ? 2.2 : -2.2);
    const p = projectPoint(cx, cachedGroundY(cx, z) + 1.2, z);
    if (!p || p.depth > 1400) continue;
    glowDot(ctx, p.x, p.y, clamp(p.scale * 3.2, 2, 12), PAL.gold, 0.8);
  }
  for (const off of [-1.4, 1.4]) {
    ctx.strokeStyle = 'rgba(200,190,210,0.4)';
    ctx.lineWidth = 1.1; ctx.beginPath();
    let started = false;
    for (let z = z0; z <= z0 + 2400; z += 60) {
      const cx = valleyX(z) - 78 + off;
      const p = projectPoint(cx, cachedGroundY(cx, z) + 0.7, z);
      if (!p) { started = false; continue; }
      if (!started) { ctx.moveTo(p.x, p.y); started = true; }
      else ctx.lineTo(p.x, p.y);
    } ctx.stroke();
  }
}

// ground dressing

function drawTownLights(ctx, W, H, state) {
  const t = state.t || 0;
  const zi0 = Math.floor(cam.z / 175);
  for (let i = 0; i < 24; i++) {
    const zi = zi0 + i, fz = zi * 175 + hash2(zi, 6.1) * 100;
    let off = (hash2(zi, 4.4) - 0.5) * 660;
    if (Math.abs(off) < 95) off += off < 0 ? -130 : 130;
    const fx = valleyX(fz) + off;
    const fp = projectPoint(fx, cachedGroundY(fx, fz), fz);
    if (!fp || fp.depth > 1750 || fp.depth < 45 || fp.x < -30 || fp.x > W + 30) continue;
    const bw = clamp(fp.scale * 11, 2, 36), bh = bw * 0.72, ws = clamp(fp.scale * 1.2, 0.8, 3.6);
    ctx.fillStyle = 'rgba(158,108,84,0.95)';
    ctx.fillRect(fp.x - bw / 2, fp.y - bh * 0.58, bw, bh * 0.58);
    ctx.fillStyle = 'rgba(84,48,54,0.97)'; ctx.beginPath();
    ctx.moveTo(fp.x - bw * 0.58, fp.y - bh * 0.58); ctx.lineTo(fp.x, fp.y - bh);
    ctx.lineTo(fp.x + bw * 0.58, fp.y - bh * 0.58); ctx.closePath(); ctx.fill();
    ctx.fillStyle = 'rgba(150,58,48,0.95)';
    ctx.fillRect(fp.x + bw * 0.62, fp.y - bh * 0.44, bw * 0.62, bh * 0.44);
    ctx.fillStyle = 'rgba(70,42,48,0.97)'; ctx.beginPath();
    ctx.moveTo(fp.x + bw * 0.56, fp.y - bh * 0.44); ctx.lineTo(fp.x + bw * 0.93, fp.y - bh * 0.68);
    ctx.lineTo(fp.x + bw * 1.3, fp.y - bh * 0.44); ctx.closePath(); ctx.fill();
    ctx.fillStyle = 'rgba(255,208,124,0.95)';
    ctx.fillRect(fp.x - bw * 0.3, fp.y - bh * 0.4, ws, ws);
    ctx.fillRect(fp.x + bw * 0.16, fp.y - bh * 0.4, ws, ws);
    if (fp.depth < 950) glowDot(ctx, fp.x, fp.y - bh * 0.35, clamp(fp.scale * 8, 3, 24), PAL.amber, 0.2);
  }
  const towns = (COURSE && COURSE.towns) || [];
  for (let v = 0; v < towns.length; v++) {
    const vz = towns[v].z;
    const vx = towns[v].x;
    const centre = projectPoint(vx, cachedGroundY(vx, vz), vz);
    if (!centre || centre.depth > 2100) continue;
    const houses = 26;
    for (let i = 0; i < houses; i++) {
      const hx = vx + (hash2(v * 91 + i, 1.1) - 0.5) * 340;
      const hz = vz + (hash2(v * 91 + i, 2.2) - 0.5) * 380;
      const hy = cachedGroundY(hx, hz);
      const p = projectPoint(hx, hy, hz);
      if (!p || p.depth > 2000) continue;
      const bw = clamp(p.scale * 9, 1.5, 30);
      const bh = clamp(p.scale * 6.5, 1.2, 22);
      ctx.fillStyle = 'rgba(74,50,58,0.95)'; ctx.beginPath();
      ctx.moveTo(p.x - bw / 2, p.y - bh * 0.62);
      ctx.lineTo(p.x, p.y - bh);
      ctx.lineTo(p.x + bw / 2, p.y - bh * 0.62);
      ctx.lineTo(p.x + bw / 2, p.y);
      ctx.lineTo(p.x - bw / 2, p.y); ctx.closePath(); ctx.fill();
      ctx.fillStyle = 'rgba(150,104,84,0.9)';
      ctx.fillRect(p.x - bw / 2, p.y - bh * 0.55, bw, bh * 0.55);
      const wins = p.depth < 520 ? 4 : p.depth < 1100 ? 2 : 1;
      for (let k = 0; k < wins; k++) {
        const wxp = p.x + (hash2(i * 7 + k, v) - 0.5) * bw * 0.72;
        const wyp = p.y - bh * (0.18 + hash2(i * 13 + k, v * 3) * 0.3);
        const flicker = 0.8 + 0.2 * Math.sin(t * 2.2 + i * 3.1 + k);
        ctx.fillStyle = 'rgba(255,205,120,' + (0.92 * flicker).toFixed(3) + ')';
        const ws = clamp(p.scale * 1.1, 0.8, 3.4);
        ctx.fillRect(wxp - ws / 2, wyp - ws / 2, ws, ws);
      }
      if (p.depth < 900) {
        glowDot(ctx, p.x, p.y - bh * 0.3, clamp(p.scale * 7, 3, 20), PAL.amber, 0.16);
      }
    }
    if (hash2(v, 6.6) > 0.3 && centre.depth < 1500) {
      const s = clamp(centre.scale, 0.08, 2.2);
      ctx.fillStyle = 'rgba(52,38,62,0.95)';
      ctx.fillRect(centre.x - 3 * s, centre.y - 26 * s, 6 * s, 26 * s); ctx.beginPath();
      ctx.moveTo(centre.x - 4.5 * s, centre.y - 26 * s);
      ctx.lineTo(centre.x, centre.y - 42 * s);
      ctx.lineTo(centre.x + 4.5 * s, centre.y - 26 * s); ctx.closePath(); ctx.fill();
      glowDot(ctx, centre.x, centre.y - 30 * s, 7 * s, PAL.gold, 0.75);
    }
  }
}

function drawTrees(ctx, W, H, state) {
  const stepZ = 52;
  const zStart = Math.floor((cam.z - 40) / stepZ) * stepZ;
  for (let zi = 0; zi < 17; zi++) {
    const z = zStart + zi * stepZ;
    const cx = valleyX(z);
    for (let xi = -9; xi <= 9; xi++) {
      const cellSeed = Math.floor(z / stepZ) * 31 + xi * 7;
      if (hash2(cellSeed, 14.2) < 0.2) continue;
      const x = cx + xi * 58 + (hash2(cellSeed, 2.8) - 0.5) * 40;
      const zz = z + (hash2(cellSeed, 5.1) - 0.5) * 36;
      const kind = cachedKindAt(x, zz);
      const y = cachedGroundY(x, zz);
      const density = kind.indexOf('forest') >= 0 ? 1 : y > 90 ? 0.92 : 0.55;
      if (hash2(cellSeed, 8.9) > density) continue;
      const p = projectPoint(x, y, zz);
      if (!p || p.depth > 1250 || p.x < -40 || p.x > W + 40) continue;
      const th = clamp(p.scale * (10 + hash2(cellSeed, 3.3) * 7), 2, 64);
      const tw = th * 0.42;
      const haze = clamp((p.depth - 350) / 1400, 0, 0.65);
      const col = mix([22, 54, 52], [110, 76, 112], haze);
      if (th > 9) {
        ctx.fillStyle = 'rgba(22,20,44,0.3)';
        ellipse(ctx, p.x + tw * 0.75, p.y + th * 0.02, tw * 0.85, Math.max(th * 0.055, 1)); ctx.fill();
      }
      ctx.fillStyle = rgba(col, 0.96); ctx.beginPath();
      ctx.moveTo(p.x - tw / 2, p.y);
      ctx.lineTo(p.x, p.y - th * 0.72);
      ctx.lineTo(p.x + tw / 2, p.y); ctx.closePath();
      ctx.fill(); ctx.beginPath();
      ctx.moveTo(p.x - tw * 0.34, p.y - th * 0.42);
      ctx.lineTo(p.x, p.y - th);
      ctx.lineTo(p.x + tw * 0.34, p.y - th * 0.42); ctx.closePath(); ctx.fill();
      if (th > 20 && hash2(cellSeed, 11.1) > 0.45) { ctx.beginPath();
        ctx.moveTo(p.x + tw * 0.28, p.y);
        ctx.lineTo(p.x + tw * 0.52, p.y - th * 0.52);
        ctx.lineTo(p.x + tw * 0.76, p.y); ctx.closePath(); ctx.fill();
      }
      if (th > 16) {
        ctx.fillStyle = 'rgba(60,40,34,0.95)';
        ctx.fillRect(p.x - 1.2, p.y - th * 0.1, 2.4, th * 0.1);
        ctx.strokeStyle = 'rgba(255,166,96,0.4)';
        ctx.lineWidth = 1.2; ctx.beginPath();
        ctx.moveTo(p.x, p.y - th);
        ctx.lineTo(p.x - tw * 0.34, p.y - th * 0.42); ctx.stroke();
      }
    }
  }
}

function drawLighthouse(ctx, W, H, state) {
  const lh = (COURSE && COURSE.lighthouse) || null;
  if (!lh) return;
  const lz = lh.z;
  const lx = lh.x;
  const ly = cachedGroundY(lx, lz);
  const base = projectPoint(lx, ly, lz);
  if (!base || base.depth > 2600) return;
  const s = clamp(base.scale, 0.05, 3.2);
  const towerH = 34 * s;
  const t = state.t || 0;
  const ang = t * 0.55;
  const beamLen = 300 * s;
  const bx = base.x + Math.cos(ang) * beamLen;
  const by = base.y - towerH + Math.sin(ang) * beamLen * 0.16;
  const bg = ctx.createLinearGradient(base.x, base.y - towerH, bx, by);
  bg.addColorStop(0, 'rgba(255,230,170,0.5)');
  bg.addColorStop(1, 'rgba(255,230,170,0)');
  ctx.fillStyle = bg; ctx.beginPath();
  ctx.moveTo(base.x, base.y - towerH);
  ctx.lineTo(bx, by - 13 * s);
  ctx.lineTo(bx, by + 13 * s); ctx.closePath(); ctx.fill();
  for (let i = 0; i < 4; i++) {
    const y0 = base.y - (towerH * i) / 4;
    const y1 = base.y - (towerH * (i + 1)) / 4;
    const w0 = (7.5 - i * 0.9) * s;
    const w1 = (7.5 - (i + 1) * 0.9) * s;
    ctx.fillStyle = i % 2 === 0 ? 'rgba(240,226,205,0.97)' : 'rgba(188,62,52,0.97)'; ctx.beginPath();
    ctx.moveTo(base.x - w0 / 2, y0);
    ctx.lineTo(base.x + w0 / 2, y0);
    ctx.lineTo(base.x + w1 / 2, y1);
    ctx.lineTo(base.x - w1 / 2, y1); ctx.closePath(); ctx.fill();
  }
  ctx.fillStyle = 'rgba(30,26,44,0.97)';
  ctx.fillRect(base.x - 3.4 * s, base.y - towerH - 6 * s, 6.8 * s, 6 * s); ctx.beginPath();
  ctx.moveTo(base.x - 4.4 * s, base.y - towerH - 6 * s);
  ctx.lineTo(base.x, base.y - towerH - 11 * s);
  ctx.lineTo(base.x + 4.4 * s, base.y - towerH - 6 * s); ctx.closePath(); ctx.fill();
  glowDot(ctx, base.x, base.y - towerH - 3 * s, 15 * s, PAL.gold, 0.9);
}

function drawWindTurbines(ctx, W, H, state) {
  const t = state.t || 0;
  const spacing = 620;
  const first = Math.floor((cam.z - 100) / spacing);
  for (let i = first; i < first + 5; i++) {
    const z = i * spacing + 240 + hash2(i, 17.7) * 180;
    const x = valleyX(z) + 400 + hash2(i, 3.9) * 90;
    const y = cachedGroundY(x, z);
    const base = projectPoint(x, y, z);
    if (!base || base.depth > 2400 || base.depth < 60) continue;
    const s = clamp(base.scale, 0.04, 2.4);
    const mastH = 52 * s;
    const hubX = base.x;
    const hubY = base.y - mastH;
    const haze = clamp((base.depth - 400) / 1800, 0, 0.6);
    const col = rgba(mix([228, 220, 226], [140, 100, 140], haze), 0.92);
    ctx.strokeStyle = col;
    ctx.lineWidth = Math.max(2.6 * s, 1); ctx.beginPath();
    ctx.moveTo(base.x, base.y);
    ctx.lineTo(hubX, hubY); ctx.stroke();
    const blade = 30 * s;
    ctx.lineWidth = Math.max(1.9 * s, 0.9);
    for (let b = 0; b < 3; b++) {
      const a = t * 0.9 + i * 1.7 + (b * Math.PI * 2) / 3; ctx.beginPath();
      ctx.moveTo(hubX, hubY);
      ctx.lineTo(hubX + Math.cos(a) * blade, hubY + Math.sin(a) * blade); ctx.stroke();
    }
    ctx.fillStyle = col; ctx.beginPath();
    ctx.arc(hubX, hubY, Math.max(2.2 * s, 1), 0, Math.PI * 2); ctx.fill();
    if (Math.sin(t * 2.4 + i * 2.1) > 0.55) {
      glowDot(ctx, hubX, hubY - 3 * s, 6 * s, [255, 70, 60], 0.85);
    }
  }
}

// course furniture

function drawRings(ctx, W, H, state) {
  const rings = courseRings();
  const t = state.t || 0;
  const items = [];
  for (let i = 0; i < rings.length; i++) {
    const r = rings[i];
    const p = projectPoint(r.x, r.y, r.z);
    if (!p || p.depth > 3200) continue;
    items.push({ ring: r, index: i, p });
  }
  items.sort((a, b) => b.p.depth - a.p.depth);
  const squash = clamp(Math.abs(cam.cosH), 0.3, 1);

  for (const it of items) {
    const { ring, index, p } = it;
    const isNext = index === state.ringIndex;
    const isPassed = index < state.ringIndex;
    const rPx = ringRadius(ring) * p.scale;
    if (rPx < 2) continue;
    const rx = rPx * squash;
    const ry = rPx;
    const pulse = isNext ? 1 + Math.sin(t * 3.4) * 0.035 : 1;

    const gy = groundY(ring.x, ring.z);
    const gp = projectPoint(ring.x, gy, ring.z);
    if (gp && !isPassed) {
      const colW = clamp(rx * 0.34, 2, 46);
      const lg = ctx.createLinearGradient(0, p.y, 0, gp.y);
      const base = isNext ? PAL.amber : PAL.teal;
      lg.addColorStop(0, rgba(base, isNext ? 0.3 : 0.13));
      lg.addColorStop(1, rgba(base, 0));
      ctx.fillStyle = lg; ctx.beginPath();
      ctx.moveTo(p.x - colW, p.y + ry * 0.4);
      ctx.lineTo(p.x + colW, p.y + ry * 0.4);
      ctx.lineTo(gp.x + colW * 1.7, gp.y);
      ctx.lineTo(gp.x - colW * 1.7, gp.y); ctx.closePath(); ctx.fill();
      ctx.fillStyle = rgba(base, isNext ? 0.3 : 0.14);
      ellipse(ctx, gp.x, gp.y, colW * 2.1, colW * 0.55); ctx.fill();
    }

    ctx.save();
    if (isNext) {
      ctx.shadowColor = 'rgba(255,166,60,0.95)';
      ctx.shadowBlur = clamp(rPx * 0.55, 8, 46);
    }
    const alpha = isPassed ? 0.28 : isNext ? 1 : 0.82;
    if (isNext) {
      ctx.strokeStyle = 'rgba(255,166,60,0.20)';
      ctx.lineWidth = clamp(rPx * 0.34, 4, 64);
      ellipse(ctx, p.x, p.y, rx * pulse, ry * pulse); ctx.stroke();
    }
    ctx.strokeStyle = isPassed
      ? 'rgba(120,230,190,' + alpha + ')'
      : isNext
        ? 'rgba(255,176,66,' + alpha + ')'
        : 'rgba(72,214,204,' + alpha + ')';
    ctx.lineWidth = clamp(rPx * (isNext ? 0.16 : 0.12), 2, 30);
    ellipse(ctx, p.x, p.y, rx * pulse, ry * pulse); ctx.stroke();
    ctx.shadowBlur = 0;
    ctx.strokeStyle = isNext
      ? 'rgba(255,238,196,' + alpha + ')'
      : 'rgba(220,255,250,' + alpha * 0.85 + ')';
    ctx.lineWidth = clamp(rPx * 0.045, 1, 8);
    ellipse(ctx, p.x, p.y, rx * 0.93 * pulse, ry * 0.93 * pulse); ctx.stroke();
    ctx.strokeStyle = 'rgba(58,30,58,' + alpha * 0.55 + ')';
    ctx.lineWidth = clamp(rPx * 0.03, 1, 5);
    ellipse(ctx, p.x, p.y, rx * 1.075 * pulse, ry * 1.075 * pulse); ctx.stroke();
    ctx.restore();

    if (rPx > 14 && !isPassed) {
      const dots = 12;
      for (let k = 0; k < dots; k++) {
        const a = (k / dots) * Math.PI * 2 + (isNext ? t * 1.4 : 0);
        const dx = Math.cos(a) * rx * pulse;
        const dy = Math.sin(a) * ry * pulse;
        const lit = isNext ? 0.55 + 0.45 * Math.sin(t * 5 - k * 1.05) : 0.6;
        glowDot(ctx, p.x + dx, p.y + dy, clamp(rPx * 0.09, 2, 13),
          isNext ? PAL.gold : PAL.teal, 0.75 * lit);
      }
    }

    if (isNext && rPx > 18) {
      for (let k = 0; k < 16; k++) {
        const a = hash2(k, 17.3) * Math.PI * 2 + t * (0.5 + hash2(k, 3.9) * 0.6);
        const rr = 1.1 + hash2(k, 8.8) * 0.22;
        glowDot(ctx, p.x + Math.cos(a) * rx * rr, p.y + Math.sin(a) * ry * rr,
          clamp(rPx * 0.055, 1.6, 9), PAL.gold, 0.32 + 0.48 * Math.abs(Math.sin(t * 2.6 + k * 2.4)));
      }
    }
    if (isNext && rPx > 20 && state.shot !== 'cover') {
      const bob = Math.sin(t * 3.4) * rPx * 0.04;
      ctx.fillStyle = 'rgba(255,214,120,0.95)';
      for (const sgn of [-1, 1]) {
        const cxp = p.x + sgn * rx * 0.42;
        const cyp = p.y - ry * 1.22 + bob;
        const s = clamp(rPx * 0.16, 5, 30); ctx.beginPath();
        ctx.moveTo(cxp - s, cyp - s * 0.6);
        ctx.lineTo(cxp, cyp + s * 0.35);
        ctx.lineTo(cxp + s, cyp - s * 0.6);
        ctx.lineTo(cxp + s, cyp - s * 0.05);
        ctx.lineTo(cxp, cyp + s * 0.9);
        ctx.lineTo(cxp - s, cyp - s * 0.05); ctx.closePath(); ctx.fill();
      }
    }
  }
}

function drawDropTargets(ctx, W, H, state) {
  const drops = courseDrops();
  const t = state.t || 0;
  for (let i = 0; i < drops.length; i++) {
    const d = drops[i];
    const gy = Number.isFinite(d.y) ? d.y : groundY(d.x, d.z);
    const p = projectPoint(d.x, gy + 0.8, d.z);
    if (!p || p.depth > 2600) continue;
    const isNext = i === state.dropIndex;
    const done = i < state.dropIndex;
    const base = done ? [120, 230, 190] : isNext ? PAL.amber : PAL.teal;
    const rPx = clamp((d.r || d.radius || 60) * p.scale, 3, 420);
    const pulse = isNext ? 1 + Math.sin(t * 3) * 0.08 : 1;
    if (!done) {
      const top = projectPoint(d.x, gy + 64, d.z);
      if (top) {
        const lg = ctx.createLinearGradient(0, top.y, 0, p.y);
        lg.addColorStop(0, rgba(base, 0));
        lg.addColorStop(1, rgba(base, isNext ? 0.34 : 0.16));
        ctx.fillStyle = lg;
        const wTop = clamp(rPx * 0.1, 1, 16); ctx.beginPath();
        ctx.moveTo(top.x - wTop, top.y);
        ctx.lineTo(top.x + wTop, top.y);
        ctx.lineTo(p.x + rPx * 0.5, p.y);
        ctx.lineTo(p.x - rPx * 0.5, p.y); ctx.closePath(); ctx.fill();
        glowDot(ctx, top.x, top.y, clamp(rPx * 0.22, 3, 22), base, 0.8);
      }
    }
    const alpha = done ? 0.35 : 0.95;
    ctx.strokeStyle = rgba(base, alpha);
    ctx.lineWidth = clamp(rPx * 0.07, 1.4, 9);
    ellipse(ctx, p.x, p.y, rPx * pulse, rPx * 0.3 * pulse); ctx.stroke();
    ctx.strokeStyle = rgba([255, 240, 210], alpha * 0.9);
    ctx.lineWidth = clamp(rPx * 0.04, 1, 5);
    ellipse(ctx, p.x, p.y, rPx * 0.62 * pulse, rPx * 0.19 * pulse); ctx.stroke();
    ctx.fillStyle = rgba(base, alpha * 0.5);
    ellipse(ctx, p.x, p.y, rPx * 0.3, rPx * 0.1); ctx.fill();
    if (rPx > 18 && !done) {
      for (let k = 0; k < 4; k++) {
        const a = (k / 4) * Math.PI * 2 + 0.4;
        const fx = p.x + Math.cos(a) * rPx;
        const fy = p.y + Math.sin(a) * rPx * 0.3;
        const fh = clamp(rPx * 0.34, 5, 42);
        ctx.strokeStyle = 'rgba(240,230,210,0.9)';
        ctx.lineWidth = 1.6; ctx.beginPath();
        ctx.moveTo(fx, fy);
        ctx.lineTo(fx, fy - fh); ctx.stroke();
        ctx.fillStyle = rgba(PAL.red, 0.95); ctx.beginPath();
        ctx.moveTo(fx, fy - fh);
        ctx.lineTo(fx + fh * 0.55, fy - fh * 0.82);
        ctx.lineTo(fx, fy - fh * 0.64); ctx.closePath(); ctx.fill();
      }
    }
  }
}

function drawRunway(ctx, W, H, state) {
  const rw = runwaySpec();
  const t = state.t || 0;
  const halfL = rw.length / 2;
  const halfW = rw.width / 2;
  const yAt = (x, z) => (rw.y !== null ? rw.y : groundY(x, z)) + 0.7;
  const corners = [
    projectPoint(rw.x - halfW, yAt(rw.x - halfW, rw.z - halfL), rw.z - halfL),
    projectPoint(rw.x + halfW, yAt(rw.x + halfW, rw.z - halfL), rw.z - halfL),
    projectPoint(rw.x + halfW, yAt(rw.x + halfW, rw.z + halfL), rw.z + halfL),
    projectPoint(rw.x - halfW, yAt(rw.x - halfW, rw.z + halfL), rw.z + halfL),
  ];
  if (corners.some((c) => !c) || corners[0].depth > 3400) {
    if (!corners[0] || corners[0].depth > 3400) return;
  }
  const apron = [
    projectPoint(rw.x - halfW - 46, yAt(rw.x - halfW - 46, rw.z - halfL - 70), rw.z - halfL - 70),
    projectPoint(rw.x + halfW + 46, yAt(rw.x + halfW + 46, rw.z - halfL - 70), rw.z - halfL - 70),
    projectPoint(rw.x + halfW + 46, yAt(rw.x + halfW + 46, rw.z + halfL + 70), rw.z + halfL + 70),
    projectPoint(rw.x - halfW - 46, yAt(rw.x - halfW - 46, rw.z + halfL + 70), rw.z + halfL + 70),
  ];
  if (apron.every((c) => c)) {
    ctx.fillStyle = 'rgba(198,164,116,0.5)';
    poly(ctx, apron); ctx.fill();
  }
  const g = ctx.createLinearGradient(0, corners[2].y, 0, corners[0].y);
  g.addColorStop(0, '#3a3648');
  g.addColorStop(1, '#262233');
  ctx.fillStyle = g;
  poly(ctx, corners); ctx.fill();
  ctx.strokeStyle = 'rgba(240,230,210,0.5)';
  ctx.lineWidth = 1.4; ctx.stroke();

  const lerpPt = (a, b, u) => ({ x: lerp(a.x, b.x, u), y: lerp(a.y, b.y, u) });
  for (let k = 0; k < 6; k++) {
    const u0 = 0.08 + k * 0.145;
    const a = lerpPt(corners[0], corners[1], u0);
    const b = lerpPt(corners[0], corners[1], u0 + 0.075);
    const a2 = lerpPt(corners[3], corners[2], u0);
    const b2 = lerpPt(corners[3], corners[2], u0 + 0.075);
    ctx.fillStyle = 'rgba(245,240,228,0.92)';
    poly(ctx, [a, b, lerpPt(b, b2, 0.045), lerpPt(a, a2, 0.045)]); ctx.fill();
  }
  for (let i = 0; i < 14; i++) {
    const u = 0.06 + i * 0.066;
    const near = projectPoint(rw.x, yAt(rw.x, rw.z - halfL + rw.length * u),
      rw.z - halfL + rw.length * u);
    const far = projectPoint(rw.x, yAt(rw.x, rw.z - halfL + rw.length * (u + 0.032)),
      rw.z - halfL + rw.length * (u + 0.032));
    if (!near || !far) continue;
    ctx.strokeStyle = 'rgba(245,240,228,0.9)';
    ctx.lineWidth = clamp(near.scale * 0.9, 1, 7); ctx.beginPath();
    ctx.moveTo(near.x, near.y);
    ctx.lineTo(far.x, far.y); ctx.stroke();
  }
  for (let i = 0; i <= 16; i++) {
    const z = rw.z - halfL + (rw.length * i) / 16;
    for (const sgn of [-1, 1]) {
      const x = rw.x + sgn * (halfW + 2.5);
      const p = projectPoint(x, yAt(x, z) + 0.6, z);
      if (!p) continue;
      const seq = 0.65 + 0.35 * Math.sin(t * 4 - i * 0.9);
      glowDot(ctx, p.x, p.y, clamp(p.scale * 3.6, 2.5, 17), PAL.amber, 0.9 * seq);
      ctx.fillStyle = 'rgba(255,232,180,0.95)'; ctx.beginPath();
      ctx.arc(p.x, p.y, clamp(p.scale * 0.5, 0.8, 2.6), 0, Math.PI * 2); ctx.fill();
    }
  }
  for (let i = 1; i <= 5; i++) {
    const z = rw.z - halfL - i * 34;
    const p = projectPoint(rw.x, yAt(rw.x, z) + 1.4, z);
    if (!p) continue;
    const chase = Math.sin(t * 6 - i * 1.3) > 0.2 ? 1 : 0.35;
    glowDot(ctx, p.x, p.y, clamp(p.scale * 4.6, 3, 20), [255, 250, 230], 0.95 * chase);
  }
  for (let k = 0; k < 4; k++) {
    const x = rw.x - halfW - 9 - k * 4.5;
    const z = rw.z - halfL + 66;
    const p = projectPoint(x, yAt(x, z) + 1, z);
    if (!p) continue;
    glowDot(ctx, p.x, p.y, clamp(p.scale * 2.8, 2, 12),
      k < 2 ? [255, 80, 64] : [255, 246, 224], 0.95);
  }
  drawAirfieldBuildings(ctx, W, H, state, rw);
}

function drawAirfieldBuildings(ctx, W, H, state, rw) {
  const t = state.t || 0;
  const spots = [
    { dx: 74, dz: -90, w: 34, h: 13, roof: '#7a4a52' },
    { dx: 82, dz: -30, w: 26, h: 10, roof: '#5d5468' },
    { dx: -72, dz: 40, w: 30, h: 11, roof: '#6e4a4a' },
  ];
  for (const s of spots) {
    const x = rw.x + s.dx;
    const z = rw.z + s.dz;
    const gy = cachedGroundY(x, z);
    const p = projectPoint(x, gy, z);
    if (!p || p.depth > 1900) continue;
    const bw = clamp(s.w * p.scale, 3, 220);
    const bh = clamp(s.h * p.scale, 2, 84);
    ctx.fillStyle = 'rgba(122,92,84,0.96)';
    ctx.fillRect(p.x - bw / 2, p.y - bh * 0.68, bw, bh * 0.68);
    ctx.fillStyle = s.roof; ctx.beginPath();
    ctx.moveTo(p.x - bw * 0.56, p.y - bh * 0.68);
    ctx.lineTo(p.x, p.y - bh);
    ctx.lineTo(p.x + bw * 0.56, p.y - bh * 0.68); ctx.closePath(); ctx.fill();
    ctx.fillStyle = 'rgba(255,196,110,0.85)';
    ctx.fillRect(p.x - bw * 0.3, p.y - bh * 0.52, bw * 0.6, bh * 0.52);
    ctx.fillStyle = 'rgba(90,60,50,0.55)';
    for (let k = 1; k < 4; k++) {
      ctx.fillRect(p.x - bw * 0.3 + (bw * 0.6 * k) / 4, p.y - bh * 0.52, 1.4, bh * 0.52);
    }
  }
  const tx = rw.x + 66;
  const tz = rw.z + 70;
  const tp = projectPoint(tx, cachedGroundY(tx, tz), tz);
  if (tp && tp.depth < 1900) {
    const s = clamp(tp.scale, 0.05, 2.6);
    ctx.fillStyle = 'rgba(216,200,184,0.96)';
    ctx.fillRect(tp.x - 3.4 * s, tp.y - 30 * s, 6.8 * s, 30 * s);
    ctx.fillStyle = 'rgba(38,34,54,0.97)';
    ctx.fillRect(tp.x - 6 * s, tp.y - 38 * s, 12 * s, 8 * s);
    ctx.fillStyle = 'rgba(255,214,140,0.95)';
    ctx.fillRect(tp.x - 5 * s, tp.y - 36.4 * s, 10 * s, 4.6 * s);
    if (Math.sin(t * 3.2) > 0.3) {
      glowDot(ctx, tp.x, tp.y - 40 * s, 7 * s, [120, 255, 190], 0.9);
    }
  }
  const wx = rw.x - rw.width / 2 - 16;
  const wz = rw.z - rw.length / 2 + 40;
  const wp = projectPoint(wx, cachedGroundY(wx, wz), wz);
  if (wp && wp.depth < 1500) {
    const s = clamp(wp.scale, 0.05, 2.6);
    const topY = wp.y - 11 * s;
    ctx.strokeStyle = 'rgba(235,228,214,0.95)';
    ctx.lineWidth = Math.max(1.4 * s, 1); ctx.beginPath();
    ctx.moveTo(wp.x, wp.y);
    ctx.lineTo(wp.x, topY); ctx.stroke();
    const droop = clamp(6 - Math.abs(state.wind || 0) * 0.5, 0.5, 6) * s;
    const dir = (state.wind || 0) >= 0 ? 1 : -1;
    for (let k = 0; k < 4; k++) {
      const x0 = wp.x + dir * k * 3.4 * s;
      const y0 = topY + droop * (k / 4);
      const x1 = wp.x + dir * (k + 1) * 3.4 * s;
      const y1 = topY + droop * ((k + 1) / 4);
      const r0 = (2.1 - k * 0.42) * s;
      const r1 = (2.1 - (k + 1) * 0.42) * s;
      ctx.fillStyle = k % 2 === 0 ? 'rgba(242,120,52,0.97)' : 'rgba(245,240,228,0.97)'; ctx.beginPath();
      ctx.moveTo(x0, y0 - r0);
      ctx.lineTo(x1, y1 - r1);
      ctx.lineTo(x1, y1 + r1);
      ctx.lineTo(x0, y0 + r0); ctx.closePath(); ctx.fill();
    }
  }
}

function drawFallingCargo(ctx, W, H, state) {
  const c = state.cargoFalling;
  if (!c) return;
  const p = projectPoint(c.x, c.y, c.z);
  if (!p) return;
  const s = clamp(p.scale, 0.1, 6) * 1.35;
  const sway = Math.sin((state.t || 0) * 2.1) * 3 * s;
  ctx.fillStyle = 'rgba(246,231,199,0.97)'; ctx.beginPath();
  ctx.ellipse(p.x + sway, p.y - 9 * s, 8.5 * s, 4.6 * s, 0, Math.PI, Math.PI * 2); ctx.closePath(); ctx.fill();
  ctx.fillStyle = 'rgba(196,52,44,0.95)'; ctx.beginPath();
  ctx.ellipse(p.x + sway, p.y - 9 * s, 3.4 * s, 4.4 * s, 0, Math.PI, Math.PI * 2); ctx.closePath(); ctx.fill();
  ctx.strokeStyle = 'rgba(240,232,214,0.85)';
  ctx.lineWidth = Math.max(s * 0.35, 0.8);
  for (const off of [-7.5, -2.5, 2.5, 7.5]) { ctx.beginPath();
    ctx.moveTo(p.x + sway + off * s, p.y - 8.6 * s);
    ctx.lineTo(p.x, p.y - 2.4 * s); ctx.stroke();
  }
  ctx.fillStyle = 'rgba(146,104,62,0.98)';
  ctx.fillRect(p.x - 3 * s, p.y - 2.6 * s, 6 * s, 5.2 * s);
  ctx.strokeStyle = 'rgba(84,56,32,0.95)';
  ctx.lineWidth = Math.max(s * 0.4, 0.9);
  ctx.strokeRect(p.x - 3 * s, p.y - 2.6 * s, 6 * s, 5.2 * s); ctx.beginPath();
  ctx.moveTo(p.x - 3 * s, p.y - 2.6 * s);
  ctx.lineTo(p.x + 3 * s, p.y + 2.6 * s);
  ctx.moveTo(p.x + 3 * s, p.y - 2.6 * s);
  ctx.lineTo(p.x - 3 * s, p.y + 2.6 * s); ctx.stroke();
  if (Math.sin((state.t || 0) * 6) > 0) {
    glowDot(ctx, p.x, p.y - 3.4 * s, 4.5 * s, PAL.amber, 0.9);
  }
}

// plane

function drawPlaneShadow(ctx, W, H, state) {
  const p = state.plane;
  const gy = groundY(p.x, p.z);
  const alt = p.y - gy;
  if (alt > 130) return;
  const sp = projectPoint(p.x + alt * 0.32, gy + 0.7, p.z + alt * 0.1);
  if (!sp) return;
  const a = clamp(0.42 - alt / 340, 0.05, 0.42);
  const rx = clamp(6.4 * sp.scale, 6, 190);
  ctx.fillStyle = 'rgba(24,16,38,' + a.toFixed(3) + ')';
  ellipse(ctx, sp.x, sp.y, rx, rx * 0.24); ctx.fill();
  ellipse(ctx, sp.x, sp.y, rx * 0.55, rx * 0.16); ctx.fill();
}

function drawWingtipTrails(ctx, cx, cy, S, state) {
  const p = state.plane;
  const roll = Math.abs(p.roll || 0);
  const speed = p.speed || 0;
  const strength = clamp(0.32 + roll / 55, 0, 1) * clamp(speed / 55, 0.35, 1);
  if (strength < 0.05) return;
  const t = state.t || 0;
  for (const sgn of [-1, 1]) {
    for (let k = 0; k < 3; k++) {
      ctx.strokeStyle = 'rgba(245,238,255,' + (0.52 * strength * (1 - k * 0.28)).toFixed(3) + ')';
      ctx.lineWidth = 3.4 - k * 0.9; ctx.beginPath();
      const x0 = cx + sgn * S * (0.485 - k * 0.012);
      const y0 = cy - S * 0.035 + k * 2.5;
      ctx.moveTo(x0, y0);
      ctx.bezierCurveTo(
        x0 - sgn * S * 0.1, y0 + S * 0.1 + Math.sin(t * 5 + k) * 3,
        x0 - sgn * S * 0.22, y0 + S * 0.24,
        x0 - sgn * S * 0.34, y0 + S * 0.56
      ); ctx.stroke();
    }
  }
}

function drawExhaustPuffs(ctx, cx, cy, S, state) {
  const p = state.plane;
  const t = state.t || 0;
  const thr = clamp(p.throttle || 0, 0, 1);
  if (thr < 0.08) return;
  for (const sgn of [-1, 1]) {
    for (let k = 0; k < 6; k++) {
      const phase = wrap01(t * (0.9 + thr * 1.5) + k / 6 + (sgn > 0 ? 0.31 : 0));
      const x = cx + sgn * S * (0.075 + phase * 0.05);
      const y = cy + S * (0.02 + phase * 0.44);
      const r = S * (0.016 + phase * 0.06);
      const a = 0.34 * thr * (1 - phase);
      ctx.fillStyle = 'rgba(226,214,226,' + a.toFixed(3) + ')'; ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
    }
  }
}

function drawPlaneChase(ctx, W, H, state) {
  const p = state.plane;
  const pp = projectPoint(p.x, p.y, p.z);
  if (!pp) return;
  const S = clamp(11.4 * pp.scale, W * 0.17, W * 0.44);
  const cx = pp.x;
  const cy = pp.y + S * 0.02;

  drawWingtipTrails(ctx, cx, cy, S, state);
  drawExhaustPuffs(ctx, cx, cy, S, state);

  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(clamp(p.roll || 0, -70, 70) * DEG * 0.68);
  ctx.translate(0, clamp(p.pitch || 0, -30, 30) * -S * 0.0016);

  const t = state.t || 0;
  const propA = p.propAngle || t * 40;

  const noseY = -S * 0.175;
  const propR = S * 0.118;
  const disc = ctx.createRadialGradient(0, noseY, propR * 0.1, 0, noseY, propR);
  disc.addColorStop(0, 'rgba(240,226,205,0.05)');
  disc.addColorStop(0.78, 'rgba(240,226,205,0.10)');
  disc.addColorStop(0.96, 'rgba(255,214,150,0.30)');
  disc.addColorStop(1, 'rgba(255,214,150,0)');
  ctx.fillStyle = disc; ctx.beginPath();
  ctx.arc(0, noseY, propR, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = 'rgba(255,222,170,0.65)';
  ctx.lineWidth = Math.max(S * 0.004, 1.2); ctx.beginPath();
  ctx.arc(0, noseY, propR * 0.985, 0, Math.PI * 2); ctx.stroke();
  for (let b = 0; b < 2; b++) {
    const a = propA + b * Math.PI;
    ctx.save();
    ctx.translate(0, noseY);
    ctx.rotate(a);
    const bg2 = ctx.createLinearGradient(0, 0, propR, 0);
    bg2.addColorStop(0, 'rgba(52,40,44,0.55)');
    bg2.addColorStop(1, 'rgba(52,40,44,0.12)');
    ctx.fillStyle = bg2; ctx.beginPath();
    ctx.ellipse(propR * 0.55, 0, propR * 0.46, propR * 0.085, 0, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = 'rgba(255,196,64,0.75)'; ctx.beginPath();
    ctx.ellipse(propR * 0.93, 0, propR * 0.07, propR * 0.075, 0, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
  }

  const tailY = S * 0.275;
  const tailHalf = S * 0.185;
  const tailGrad = ctx.createLinearGradient(-tailHalf, 0, tailHalf, 0);
  tailGrad.addColorStop(0, '#d8c49c');
  tailGrad.addColorStop(0.5, '#f6e7c7');
  tailGrad.addColorStop(1, '#e8b98e');
  ctx.fillStyle = tailGrad; ctx.beginPath();
  ctx.moveTo(-tailHalf, tailY - S * 0.012);
  ctx.quadraticCurveTo(-tailHalf * 0.4, tailY - S * 0.038, 0, tailY - S * 0.034);
  ctx.quadraticCurveTo(tailHalf * 0.4, tailY - S * 0.038, tailHalf, tailY - S * 0.012);
  ctx.quadraticCurveTo(tailHalf * 0.5, tailY + S * 0.03, 0, tailY + S * 0.032);
  ctx.quadraticCurveTo(-tailHalf * 0.5, tailY + S * 0.03, -tailHalf, tailY - S * 0.012); ctx.closePath(); ctx.fill();
  for (const sgn of [-1, 1]) {
    ctx.fillStyle = '#c4342c'; ctx.beginPath();
    ctx.moveTo(sgn * tailHalf * 0.8, tailY - S * 0.026);
    ctx.lineTo(sgn * tailHalf, tailY - S * 0.012);
    ctx.quadraticCurveTo(sgn * tailHalf * 0.9, tailY + S * 0.018, sgn * tailHalf * 0.8, tailY + S * 0.02); ctx.closePath();
    ctx.fill();
  }
  ctx.strokeStyle = 'rgba(120,84,58,0.5)';
  ctx.lineWidth = Math.max(S * 0.003, 1); ctx.beginPath();
  ctx.moveTo(-tailHalf * 0.92, tailY + S * 0.008);
  ctx.quadraticCurveTo(0, tailY + S * 0.02, tailHalf * 0.92, tailY + S * 0.008); ctx.stroke();

  const wingY = -S * 0.045;
  const wingGrad = ctx.createLinearGradient(-S / 2, 0, S / 2, 0);
  wingGrad.addColorStop(0, '#cdb28a');
  wingGrad.addColorStop(0.32, '#f2dfba');
  wingGrad.addColorStop(0.55, '#fbeecb');
  wingGrad.addColorStop(0.82, '#f0cf9e');
  wingGrad.addColorStop(1, '#dfae7e');
  ctx.fillStyle = wingGrad; ctx.beginPath();
  ctx.moveTo(-S * 0.5, wingY - S * 0.028);
  ctx.quadraticCurveTo(-S * 0.25, wingY - S * 0.052, 0, wingY - S * 0.055);
  ctx.quadraticCurveTo(S * 0.25, wingY - S * 0.052, S * 0.5, wingY - S * 0.028);
  ctx.quadraticCurveTo(S * 0.505, wingY + S * 0.004, S * 0.47, wingY + S * 0.018);
  ctx.quadraticCurveTo(S * 0.24, wingY + S * 0.036, 0, wingY + S * 0.038);
  ctx.quadraticCurveTo(-S * 0.24, wingY + S * 0.036, -S * 0.47, wingY + S * 0.018);
  ctx.quadraticCurveTo(-S * 0.505, wingY + S * 0.004, -S * 0.5, wingY - S * 0.028); ctx.closePath(); ctx.fill();
  ctx.strokeStyle = 'rgba(122,82,54,0.45)';
  ctx.lineWidth = Math.max(S * 0.0032, 1); ctx.stroke();
  for (const sgn of [-1, 1]) {
    ctx.fillStyle = '#c4342c'; ctx.beginPath();
    ctx.moveTo(sgn * S * 0.415, wingY - S * 0.045);
    ctx.quadraticCurveTo(sgn * S * 0.475, wingY - S * 0.038, sgn * S * 0.5, wingY - S * 0.028);
    ctx.quadraticCurveTo(sgn * S * 0.505, wingY + S * 0.004, sgn * S * 0.47, wingY + S * 0.018);
    ctx.quadraticCurveTo(sgn * S * 0.44, wingY + S * 0.026, sgn * S * 0.415, wingY + S * 0.028); ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = 'rgba(246,231,199,0.9)';
    ctx.lineWidth = Math.max(S * 0.005, 1.4); ctx.beginPath();
    ctx.moveTo(sgn * S * 0.405, wingY - S * 0.046);
    ctx.lineTo(sgn * S * 0.405, wingY + S * 0.029); ctx.stroke();
  }
  ctx.strokeStyle = 'rgba(130,92,60,0.42)';
  ctx.lineWidth = Math.max(S * 0.0026, 0.9);
  for (const sgn of [-1, 1]) { ctx.beginPath();
    ctx.moveTo(sgn * S * 0.2, wingY + S * 0.02);
    ctx.quadraticCurveTo(sgn * S * 0.33, wingY + S * 0.012, sgn * S * 0.46, wingY + S * 0.006); ctx.stroke();
    for (let k = 0; k < 7; k++) {
      const rx2 = sgn * S * (0.13 + k * 0.05); ctx.beginPath();
      ctx.moveTo(rx2, wingY - S * 0.05 + Math.abs(rx2) * 0.045);
      ctx.lineTo(rx2, wingY + S * 0.034 - Math.abs(rx2) * 0.03); ctx.stroke();
    }
  }
  ctx.strokeStyle = 'rgba(255,186,110,0.75)';
  ctx.lineWidth = Math.max(S * 0.006, 1.6); ctx.beginPath();
  ctx.moveTo(-S * 0.5, wingY - S * 0.028);
  ctx.quadraticCurveTo(0, wingY - S * 0.062, S * 0.5, wingY - S * 0.028); ctx.stroke();

  ctx.strokeStyle = 'rgba(150,108,72,0.95)';
  ctx.lineWidth = Math.max(S * 0.008, 2);
  ctx.lineCap = 'round';
  for (const sgn of [-1, 1]) { ctx.beginPath();
    ctx.moveTo(sgn * S * 0.055, S * 0.085);
    ctx.lineTo(sgn * S * 0.21, wingY + S * 0.022);
    ctx.stroke(); ctx.beginPath();
    ctx.moveTo(sgn * S * 0.055, S * 0.105);
    ctx.lineTo(sgn * S * 0.155, wingY + S * 0.026); ctx.stroke();
  }

  for (const sgn of [-1, 1]) {
    ctx.strokeStyle = 'rgba(84,64,58,0.95)';
    ctx.lineWidth = Math.max(S * 0.011, 2.4); ctx.beginPath();
    ctx.moveTo(sgn * S * 0.045, S * 0.1);
    ctx.lineTo(sgn * S * 0.105, S * 0.195); ctx.stroke();
    ctx.save();
    ctx.translate(sgn * S * 0.11, S * 0.21);
    ctx.rotate(sgn * 0.06);
    const pant = ctx.createLinearGradient(0, -S * 0.03, 0, S * 0.045);
    pant.addColorStop(0, '#d8443a');
    pant.addColorStop(1, '#9c2822');
    ctx.fillStyle = pant; ctx.beginPath();
    ctx.ellipse(0, 0, S * 0.021, S * 0.042, 0, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = 'rgba(246,231,199,0.92)'; ctx.beginPath();
    ctx.ellipse(0, -S * 0.008, S * 0.021, S * 0.011, 0, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#241e28'; ctx.beginPath();
    ctx.ellipse(0, S * 0.036, S * 0.015, S * 0.014, 0, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
  }
  ctx.fillStyle = '#241e28'; ctx.beginPath();
  ctx.ellipse(0, S * 0.335, S * 0.011, S * 0.016, 0, 0, Math.PI * 2); ctx.fill();

  ctx.fillStyle = 'rgba(70,36,44,0.22)';
  ellipse(ctx, S * 0.012, S * 0.045, S * 0.1, S * 0.075); ctx.fill();
  ctx.strokeStyle = 'rgba(96,52,48,0.4)';
  ctx.lineWidth = Math.max(S * 0.014, 2.4); ctx.beginPath();
  ctx.moveTo(-S * 0.47, wingY + S * 0.022);
  ctx.quadraticCurveTo(0, wingY + S * 0.042, S * 0.47, wingY + S * 0.022); ctx.stroke();
  const fuse = ctx.createLinearGradient(-S * 0.085, 0, S * 0.085, 0);
  fuse.addColorStop(0, '#c9ab7e');
  fuse.addColorStop(0.3, '#f0dcb6');
  fuse.addColorStop(0.52, '#fdf0d2');
  fuse.addColorStop(0.78, '#f3d3a2');
  fuse.addColorStop(1, '#dca878');
  ctx.fillStyle = fuse; ctx.beginPath();
  ctx.moveTo(0, noseY - S * 0.012);
  ctx.bezierCurveTo(S * 0.052, noseY + S * 0.01, S * 0.082, -S * 0.085, S * 0.086, -S * 0.01);
  ctx.bezierCurveTo(S * 0.088, S * 0.07, S * 0.066, S * 0.16, S * 0.04, S * 0.24);
  ctx.bezierCurveTo(S * 0.026, S * 0.3, S * 0.014, S * 0.325, 0, S * 0.33);
  ctx.bezierCurveTo(-S * 0.014, S * 0.325, -S * 0.026, S * 0.3, -S * 0.04, S * 0.24);
  ctx.bezierCurveTo(-S * 0.066, S * 0.16, -S * 0.088, S * 0.07, -S * 0.086, -S * 0.01);
  ctx.bezierCurveTo(-S * 0.082, -S * 0.085, -S * 0.052, noseY + S * 0.01, 0, noseY - S * 0.012); ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = 'rgba(122,82,54,0.4)';
  ctx.lineWidth = Math.max(S * 0.003, 1); ctx.stroke();

  for (const sgn of [-1, 1]) {
    ctx.fillStyle = '#c4342c'; ctx.beginPath();
    ctx.moveTo(sgn * S * 0.05, -S * 0.13);
    ctx.bezierCurveTo(sgn * S * 0.084, -S * 0.05, sgn * S * 0.086, S * 0.05, sgn * S * 0.062, S * 0.16);
    ctx.bezierCurveTo(sgn * S * 0.048, S * 0.23, sgn * S * 0.03, S * 0.29, sgn * S * 0.012, S * 0.325);
    ctx.lineTo(sgn * S * 0.002, S * 0.325);
    ctx.bezierCurveTo(sgn * S * 0.034, S * 0.22, sgn * S * 0.052, S * 0.1, sgn * S * 0.056, S * 0.0);
    ctx.bezierCurveTo(sgn * S * 0.058, -S * 0.07, sgn * S * 0.046, -S * 0.115, sgn * S * 0.028, -S * 0.145); ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = 'rgba(232,170,74,0.9)';
    ctx.lineWidth = Math.max(S * 0.004, 1.2); ctx.beginPath();
    ctx.moveTo(sgn * S * 0.052, -S * 0.142);
    ctx.bezierCurveTo(sgn * S * 0.086, -S * 0.06, sgn * S * 0.088, S * 0.05, sgn * S * 0.064, S * 0.162); ctx.stroke();
  }

  ctx.fillStyle = '#a8322a'; ctx.beginPath();
  ctx.ellipse(0, noseY + S * 0.018, S * 0.052, S * 0.04, 0, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = '#7e241f'; ctx.beginPath();
  ctx.ellipse(0, noseY + S * 0.012, S * 0.04, S * 0.03, 0, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = 'rgba(30,22,26,0.9)';
  for (const sgn of [-1, 1]) { ctx.beginPath();
    ctx.ellipse(sgn * S * 0.03, noseY + S * 0.02, S * 0.013, S * 0.008, sgn * 0.4, 0, Math.PI * 2); ctx.fill();
  }
  const spinner = ctx.createRadialGradient(-S * 0.006, noseY - S * 0.006, 1, 0, noseY, S * 0.026);
  spinner.addColorStop(0, '#ffe9bd');
  spinner.addColorStop(0.6, '#e8a84e');
  spinner.addColorStop(1, '#b06a28');
  ctx.fillStyle = spinner; ctx.beginPath();
  ctx.arc(0, noseY, S * 0.024, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = 'rgba(110,64,28,0.6)';
  ctx.lineWidth = Math.max(S * 0.0026, 0.9); ctx.stroke();

  ctx.fillStyle = 'rgba(70,54,50,0.95)';
  for (const sgn of [-1, 1]) {
    ctx.save();
    ctx.translate(sgn * S * 0.072, -S * 0.055);
    ctx.rotate(sgn * 0.5);
    ctx.fillRect(-S * 0.008, 0, S * 0.016, S * 0.042);
    ctx.restore();
  }

  const glassY = -S * 0.045;
  const glass = ctx.createLinearGradient(-S * 0.055, glassY - S * 0.05, S * 0.055, glassY + S * 0.07);
  glass.addColorStop(0, '#3d6a78');
  glass.addColorStop(0.45, '#1e3a4c');
  glass.addColorStop(1, '#2c5468');
  ctx.fillStyle = glass; ctx.beginPath();
  ctx.moveTo(0, glassY - S * 0.062);
  ctx.bezierCurveTo(S * 0.052, glassY - S * 0.05, S * 0.062, glassY + S * 0.01, S * 0.052, glassY + S * 0.062);
  ctx.bezierCurveTo(S * 0.04, glassY + S * 0.095, -S * 0.04, glassY + S * 0.095, -S * 0.052, glassY + S * 0.062);
  ctx.bezierCurveTo(-S * 0.062, glassY + S * 0.01, -S * 0.052, glassY - S * 0.05, 0, glassY - S * 0.062); ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = 'rgba(90,58,40,0.85)';
  ctx.lineWidth = Math.max(S * 0.004, 1.2); ctx.stroke();
  for (let k = 0; k < 7; k++) {
    const gx = (k - 3) * S * 0.0135;
    const gy2 = glassY - S * 0.038 + Math.abs(k - 3) * S * 0.004;
    glowDot(ctx, gx, gy2, S * 0.011, k % 2 ? PAL.teal : PAL.amber, 0.9);
    ctx.fillStyle = 'rgba(255,240,205,0.95)'; ctx.beginPath();
    ctx.arc(gx, gy2, Math.max(S * 0.0032, 1), 0, Math.PI * 2); ctx.fill();
  }
  ctx.fillStyle = 'rgba(38,28,38,0.92)'; ctx.beginPath();
  ctx.arc(0, glassY + S * 0.018, S * 0.021, 0, Math.PI * 2);
  ctx.fill(); ctx.beginPath();
  ctx.ellipse(0, glassY + S * 0.062, S * 0.034, S * 0.024, 0, Math.PI, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = 'rgba(232,170,74,0.9)';
  ctx.lineWidth = Math.max(S * 0.006, 1.6); ctx.beginPath();
  ctx.moveTo(S * 0.012, glassY + S * 0.032);
  ctx.quadraticCurveTo(
    S * (0.05 + Math.sin(t * 6) * 0.008), glassY + S * 0.055,
    S * 0.085, glassY + S * (0.085 + Math.sin(t * 6 + 1) * 0.012)
  ); ctx.stroke();
  ctx.strokeStyle = 'rgba(255,186,110,0.65)';
  ctx.lineWidth = Math.max(S * 0.007, 1.8); ctx.beginPath();
  ctx.moveTo(-S * 0.04, glassY - S * 0.04);
  ctx.quadraticCurveTo(-S * 0.052, glassY + S * 0.01, -S * 0.042, glassY + S * 0.055); ctx.stroke();
  ctx.strokeStyle = 'rgba(190,230,240,0.4)';
  ctx.lineWidth = Math.max(S * 0.004, 1.2); ctx.beginPath();
  ctx.moveTo(S * 0.03, glassY - S * 0.045);
  ctx.quadraticCurveTo(S * 0.045, glassY, S * 0.038, glassY + S * 0.045); ctx.stroke();
  ctx.strokeStyle = 'rgba(90,58,40,0.7)';
  ctx.lineWidth = Math.max(S * 0.0032, 1); ctx.beginPath();
  ctx.moveTo(0, glassY - S * 0.062);
  ctx.lineTo(0, glassY + S * 0.09);
  ctx.moveTo(-S * 0.058, glassY + S * 0.012);
  ctx.quadraticCurveTo(0, glassY + S * 0.028, S * 0.058, glassY + S * 0.012); ctx.stroke();

  for (const sgn of [-1, 1]) {
    ctx.fillStyle = 'rgba(34,58,74,0.92)'; ctx.beginPath();
    ctx.ellipse(sgn * S * 0.068, S * 0.085, S * 0.014, S * 0.026, sgn * 0.12, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = 'rgba(90,58,40,0.7)';
    ctx.lineWidth = Math.max(S * 0.0026, 0.9); ctx.stroke();
  }

  const finGrad = ctx.createLinearGradient(-S * 0.03, 0, S * 0.03, 0);
  finGrad.addColorStop(0, '#e6cf9f');
  finGrad.addColorStop(0.55, '#f9ecc9');
  finGrad.addColorStop(1, '#e2b183');
  ctx.fillStyle = finGrad; ctx.beginPath();
  ctx.moveTo(-S * 0.03, S * 0.325);
  ctx.bezierCurveTo(-S * 0.032, S * 0.22, -S * 0.02, S * 0.13, -S * 0.006, S * 0.075);
  ctx.quadraticCurveTo(0, S * 0.058, S * 0.008, S * 0.075);
  ctx.bezierCurveTo(S * 0.022, S * 0.13, S * 0.032, S * 0.22, S * 0.03, S * 0.325);
  ctx.quadraticCurveTo(0, S * 0.342, -S * 0.03, S * 0.325); ctx.closePath(); ctx.fill();
  ctx.strokeStyle = 'rgba(122,82,54,0.5)';
  ctx.lineWidth = Math.max(S * 0.003, 1); ctx.stroke();
  ctx.fillStyle = '#c4342c'; ctx.beginPath();
  ctx.moveTo(-S * 0.024, S * 0.19);
  ctx.bezierCurveTo(-S * 0.018, S * 0.13, -S * 0.008, S * 0.095, 0, S * 0.078);
  ctx.bezierCurveTo(S * 0.01, S * 0.1, S * 0.02, S * 0.14, S * 0.025, S * 0.19);
  ctx.quadraticCurveTo(0, S * 0.208, -S * 0.024, S * 0.19); ctx.closePath(); ctx.fill();
  ctx.strokeStyle = 'rgba(232,170,74,0.95)';
  ctx.lineWidth = Math.max(S * 0.0045, 1.3); ctx.beginPath();
  ctx.moveTo(-S * 0.025, S * 0.2);
  ctx.quadraticCurveTo(0, S * 0.218, S * 0.026, S * 0.2); ctx.stroke();
  ctx.strokeStyle = 'rgba(120,84,58,0.55)';
  ctx.lineWidth = Math.max(S * 0.0026, 0.9); ctx.beginPath();
  ctx.moveTo(0, S * 0.22);
  ctx.lineTo(0, S * 0.328); ctx.stroke();
  ctx.fillStyle = 'rgba(246,231,199,0.95)';
  for (let k = 0; k < 3; k++) {
    ctx.fillRect(-S * 0.012 + k * S * 0.009, S * 0.145, S * 0.005, S * 0.02);
  }

  ctx.strokeStyle = 'rgba(60,46,48,0.8)';
  ctx.lineWidth = Math.max(S * 0.0022, 0.8); ctx.beginPath();
  ctx.moveTo(0, -S * 0.005);
  ctx.lineTo(0, -S * 0.035);
  ctx.moveTo(0, -S * 0.035);
  ctx.quadraticCurveTo(S * 0.004, S * 0.03, 0, S * 0.07); ctx.stroke();

  const blink = Math.sin(t * 4.6) > 0.25;
  glowDot(ctx, -S * 0.5, wingY - S * 0.012, S * 0.035, [255, 64, 54], blink ? 0.95 : 0.35);
  glowDot(ctx, S * 0.5, wingY - S * 0.012, S * 0.035, [70, 255, 150], blink ? 0.95 : 0.35);
  glowDot(ctx, 0, S * 0.332, S * 0.028, [255, 250, 235], blink ? 0.9 : 0.3);
  ctx.fillStyle = '#ff5040'; ctx.beginPath();
  ctx.arc(-S * 0.5, wingY - S * 0.012, Math.max(S * 0.007, 1.8), 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = '#46ff96'; ctx.beginPath();
  ctx.arc(S * 0.5, wingY - S * 0.012, Math.max(S * 0.007, 1.8), 0, Math.PI * 2); ctx.fill();
  if (Math.sin(t * 4.6 + 2.2) > 0.92) {
    glowDot(ctx, 0, S * 0.07, S * 0.06, [255, 255, 255], 0.95);
  }

  ctx.restore();
}

// cockpit

function drawCockpitGauge(ctx, x, y, r, frac, label, color) {
  ctx.fillStyle = '#17141f'; ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = 'rgba(214,178,120,0.85)';
  ctx.lineWidth = Math.max(r * 0.07, 1.2); ctx.stroke();
  ctx.strokeStyle = 'rgba(240,226,196,0.75)';
  ctx.lineWidth = Math.max(r * 0.045, 0.9);
  for (let k = 0; k <= 10; k++) {
    const a = Math.PI * 0.75 + (k / 10) * Math.PI * 1.5;
    const long = k % 5 === 0; ctx.beginPath();
    ctx.moveTo(x + Math.cos(a) * r * (long ? 0.72 : 0.8), y + Math.sin(a) * r * (long ? 0.72 : 0.8));
    ctx.lineTo(x + Math.cos(a) * r * 0.9, y + Math.sin(a) * r * 0.9); ctx.stroke();
  }
  ctx.strokeStyle = color;
  ctx.lineWidth = Math.max(r * 0.09, 1.4); ctx.beginPath();
  ctx.arc(x, y, r * 0.62, Math.PI * 0.75,
    Math.PI * 0.75 + clamp(frac, 0, 1) * Math.PI * 1.5); ctx.stroke();
  const na = Math.PI * 0.75 + clamp(frac, 0, 1) * Math.PI * 1.5;
  ctx.strokeStyle = '#ffd98a';
  ctx.lineWidth = Math.max(r * 0.07, 1.2);
  ctx.lineCap = 'round'; ctx.beginPath();
  ctx.moveTo(x - Math.cos(na) * r * 0.18, y - Math.sin(na) * r * 0.18);
  ctx.lineTo(x + Math.cos(na) * r * 0.78, y + Math.sin(na) * r * 0.78); ctx.stroke();
  ctx.fillStyle = '#e8c88a'; ctx.beginPath();
  ctx.arc(x, y, Math.max(r * 0.11, 1.6), 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = 'rgba(255,226,170,0.95)';
  ctx.font = '700 ' + Math.max(r * 0.34, 7) + 'px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, x, y + r * 0.52);
}

function drawCockpit(ctx, W, H, state) {
  const p = state.plane;
  const t = state.t || 0;
  const cx = W / 2;

  const noseY = H * 0.66;
  const propR = H * 0.34;
  const disc = ctx.createRadialGradient(cx, H * 0.5, propR * 0.15, cx, H * 0.5, propR);
  disc.addColorStop(0, 'rgba(240,226,205,0.02)');
  disc.addColorStop(0.85, 'rgba(240,226,205,0.07)');
  disc.addColorStop(0.97, 'rgba(255,214,150,0.22)');
  disc.addColorStop(1, 'rgba(255,214,150,0)');
  ctx.fillStyle = disc; ctx.beginPath();
  ctx.arc(cx, H * 0.5, propR, 0, Math.PI * 2); ctx.fill();
  const propA = p.propAngle || t * 40;
  for (let b = 0; b < 2; b++) {
    const a = propA + b * Math.PI;
    ctx.save();
    ctx.translate(cx, H * 0.5);
    ctx.rotate(a);
    ctx.fillStyle = 'rgba(52,40,44,0.4)'; ctx.beginPath();
    ctx.ellipse(propR * 0.55, 0, propR * 0.45, propR * 0.045, 0, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = 'rgba(255,196,64,0.65)'; ctx.beginPath();
    ctx.ellipse(propR * 0.93, 0, propR * 0.06, propR * 0.04, 0, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
  }
  const cowl = ctx.createLinearGradient(cx - W * 0.085, 0, cx + W * 0.085, 0);
  cowl.addColorStop(0, '#7e2019'); cowl.addColorStop(0.34, '#cf4438');
  cowl.addColorStop(0.56, '#b03228'); cowl.addColorStop(1, '#661813');
  ctx.fillStyle = cowl; ctx.beginPath();
  ctx.moveTo(cx - W * 0.026, noseY - H * 0.098);
  ctx.quadraticCurveTo(cx, noseY - H * 0.138, cx + W * 0.026, noseY - H * 0.098);
  ctx.bezierCurveTo(cx + W * 0.052, H * 0.64, cx + W * 0.074, H * 0.76, cx + W * 0.082, H * 0.86);
  ctx.lineTo(cx - W * 0.082, H * 0.86);
  ctx.bezierCurveTo(cx - W * 0.074, H * 0.76, cx - W * 0.052, H * 0.64, cx - W * 0.026, noseY - H * 0.098);
  ctx.closePath(); ctx.fill();
  ctx.lineWidth = 2.6;
  for (const sgn of [-1, 1]) {
    ctx.strokeStyle = sgn < 0 ? 'rgba(255,190,112,0.85)' : 'rgba(40,12,16,0.55)';
    ctx.beginPath(); ctx.moveTo(cx + sgn * W * 0.026, noseY - H * 0.098);
    ctx.bezierCurveTo(cx + sgn * W * 0.052, H * 0.64, cx + sgn * W * 0.074, H * 0.76, cx + sgn * W * 0.082, H * 0.86);
    ctx.stroke();
  }
  ctx.fillStyle = 'rgba(246,231,199,0.92)'; ctx.beginPath();
  ctx.moveTo(cx - W * 0.005, noseY - H * 0.12); ctx.lineTo(cx + W * 0.005, noseY - H * 0.12);
  ctx.lineTo(cx + W * 0.014, H * 0.86); ctx.lineTo(cx - W * 0.014, H * 0.86);
  ctx.closePath(); ctx.fill();
  ctx.strokeStyle = 'rgba(232,170,74,0.9)'; ctx.lineWidth = 1.8;
  for (const sgn of [-1, 1]) {
    ctx.beginPath(); ctx.moveTo(cx + sgn * W * 0.008, noseY - H * 0.115);
    ctx.lineTo(cx + sgn * W * 0.019, H * 0.86); ctx.stroke();
  }
  ctx.strokeStyle = 'rgba(52,16,18,0.5)'; ctx.lineWidth = 1.6;
  for (const fy of [0.685, 0.79]) {
    const hw = fy < 0.7 ? 0.058 : 0.076;
    ctx.beginPath(); ctx.moveTo(cx - W * hw, H * fy);
    ctx.quadraticCurveTo(cx, H * (fy + 0.018), cx + W * hw, H * fy); ctx.stroke();
    ctx.fillStyle = 'rgba(255,214,170,0.55)';
    for (let k = -4; k <= 4; k++) {
      if (!k) continue; ctx.beginPath();
      ctx.arc(cx + k * W * 0.014, H * (fy + 0.008) - Math.abs(k) * H * 0.0016, 1.5, 0, Math.PI * 2); ctx.fill();
    }
  }
  for (const sgn of [-1, 1]) {
    ctx.fillStyle = 'rgba(26,14,18,0.95)'; ctx.beginPath();
    ctx.ellipse(cx + sgn * W * 0.042, H * 0.74, W * 0.015, H * 0.013, sgn * 0.35, 0, Math.PI * 2);
    ctx.fill(); ctx.strokeStyle = 'rgba(255,190,112,0.6)'; ctx.lineWidth = 1.6; ctx.stroke();
    ctx.fillStyle = 'rgba(60,44,42,0.95)'; ctx.save();
    ctx.translate(cx + sgn * W * 0.078, H * 0.83); ctx.rotate(sgn * 0.5);
    ctx.fillRect(-W * 0.006, 0, W * 0.012, H * 0.035); ctx.restore();
  }
  glowDot(ctx, cx - W * 0.008, noseY - H * 0.112, H * 0.03, PAL.amber, 0.55);
  ctx.strokeStyle = 'rgba(120,255,220,0.85)';
  ctx.lineWidth = 1.8; ctx.beginPath();
  ctx.arc(cx, H * 0.47, H * 0.055, 0, Math.PI * 2);
  ctx.stroke(); ctx.beginPath();
  ctx.arc(cx, H * 0.47, H * 0.02, 0, Math.PI * 2); ctx.stroke();
  for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) { ctx.beginPath();
    ctx.moveTo(cx + dx * H * 0.062, H * 0.47 + dy * H * 0.062);
    ctx.lineTo(cx + dx * H * 0.095, H * 0.47 + dy * H * 0.095); ctx.stroke();
  }
  ctx.fillStyle = 'rgba(120,255,220,0.95)'; ctx.beginPath();
  ctx.arc(cx, H * 0.47, 2.2, 0, Math.PI * 2); ctx.fill();

  const dashTop = H * 0.735;
  const panel = ctx.createLinearGradient(0, dashTop, 0, H);
  panel.addColorStop(0, '#2c2638');
  panel.addColorStop(0.25, '#211c2e');
  panel.addColorStop(1, '#14111e');
  ctx.fillStyle = panel; ctx.beginPath();
  ctx.moveTo(0, H);
  ctx.lineTo(0, dashTop + H * 0.045);
  ctx.quadraticCurveTo(W * 0.22, dashTop - H * 0.012, cx - W * 0.13, dashTop);
  ctx.quadraticCurveTo(cx, dashTop + H * 0.022, cx + W * 0.13, dashTop);
  ctx.quadraticCurveTo(W * 0.78, dashTop - H * 0.012, W, dashTop + H * 0.045);
  ctx.lineTo(W, H); ctx.closePath(); ctx.fill();
  ctx.strokeStyle = 'rgba(255,166,96,0.5)';
  ctx.lineWidth = 2.4; ctx.beginPath();
  ctx.moveTo(0, dashTop + H * 0.045);
  ctx.quadraticCurveTo(W * 0.22, dashTop - H * 0.012, cx - W * 0.13, dashTop);
  ctx.quadraticCurveTo(cx, dashTop + H * 0.022, cx + W * 0.13, dashTop);
  ctx.quadraticCurveTo(W * 0.78, dashTop - H * 0.012, W, dashTop + H * 0.045); ctx.stroke();
  const wash = ctx.createRadialGradient(cx, H * 0.92, 10, cx, H * 0.92, W * 0.42);
  wash.addColorStop(0, 'rgba(255,176,80,0.16)');
  wash.addColorStop(1, 'rgba(255,176,80,0)');
  ctx.fillStyle = wash;
  ctx.fillRect(0, dashTop, W, H - dashTop);

  const gy = H * 0.885;
  const gr = Math.min(H * 0.082, W * 0.042);
  const spacing = gr * 2.45;
  const gauges = [
    { frac: clamp((p.speed || 0) / 85, 0, 1), label: 'SPD', color: 'rgba(255,176,72,0.95)' },
    { frac: wrap01((p.y || 0) * 3.281 / 1000), label: 'ALT', color: 'rgba(120,255,220,0.95)' },
    { frac: wrap01(((p.heading || 0) % 360) / 360), label: 'HDG', color: 'rgba(255,214,120,0.95)' },
    { frac: clamp((p.throttle || 0), 0, 1), label: 'THR', color: 'rgba(255,140,80,0.95)' },
    { frac: clamp((p.fuel || 0) / 100, 0, 1), label: 'FUEL', color: 'rgba(255,196,64,0.95)' },
    { frac: clamp((p.hull || 0) / 100, 0, 1), label: 'HULL', color: 'rgba(140,255,190,0.95)' },
  ];
  for (let i = 0; i < gauges.length; i++) {
    const gx = cx + (i - (gauges.length - 1) / 2) * spacing;
    drawCockpitGauge(ctx, gx, gy, gr, gauges[i].frac, gauges[i].label, gauges[i].color);
  }
  const lamps = [
    { on: (p.fuel || 100) < 22, color: '#ffb040', label: 'FUEL' },
    { on: (p.speed || 99) < 19 && !p.grounded, color: '#ff5040', label: 'STALL' },
    { on: (p.hull || 100) < 35, color: '#ff5040', label: 'HULL' },
    { on: true, color: '#7dffc8', label: 'MAIL' },
  ];
  ctx.font = '700 ' + Math.max(H * 0.021, 8) + 'px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (let i = 0; i < lamps.length; i++) {
    const lx = cx + (i - 1.5) * W * 0.075;
    const ly = dashTop + H * 0.052;
    const lit = lamps[i].on && (lamps[i].label === 'MAIL' || Math.sin(t * 6) > -0.2);
    if (lit) glowDot(ctx, lx, ly, H * 0.03, [255, 190, 90], 0.55);
    ctx.fillStyle = lit ? lamps[i].color : 'rgba(120,110,130,0.5)'; ctx.beginPath();
    ctx.arc(lx - W * 0.024, ly, Math.max(H * 0.009, 3), 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = lit ? 'rgba(255,236,200,0.95)' : 'rgba(160,150,170,0.6)';
    ctx.fillText(lamps[i].label, lx + W * 0.008, ly + 0.5);
  }

  ctx.fillStyle = 'rgba(22,18,32,0.96)'; ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(W * 0.085, 0);
  ctx.lineTo(W * 0.045, dashTop + H * 0.05);
  ctx.lineTo(0, H * 0.82); ctx.closePath();
  ctx.fill(); ctx.beginPath();
  ctx.moveTo(W, 0);
  ctx.lineTo(W * 0.915, 0);
  ctx.lineTo(W * 0.955, dashTop + H * 0.05);
  ctx.lineTo(W, H * 0.82); ctx.closePath();
  ctx.fill(); ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(W, 0);
  ctx.lineTo(W, H * 0.028);
  ctx.quadraticCurveTo(cx, H * 0.062, 0, H * 0.028); ctx.closePath(); ctx.fill();
  ctx.fillRect(cx - Math.max(W * 0.004, 3), H * 0.04, Math.max(W * 0.008, 6), H * 0.3);
  ctx.strokeStyle = 'rgba(255,166,96,0.4)';
  ctx.lineWidth = 2; ctx.beginPath();
  ctx.moveTo(W * 0.085, 0);
  ctx.lineTo(W * 0.045, dashTop + H * 0.05);
  ctx.moveTo(W * 0.915, 0);
  ctx.lineTo(W * 0.955, dashTop + H * 0.05); ctx.stroke();
}

// finishing

function drawSpeedStreaks(ctx, W, H, state) {
  const speed = state.plane.speed || 0;
  if (speed < 30) return;
  const t = state.t || 0;
  const strength = clamp((speed - 30) / 38, 0, 1);
  ctx.lineCap = 'round';
  for (let i = 0; i < 38; i++) {
    const side = i % 2 === 0 ? -1 : 1;
    const phase = wrap01(hash2(i, 41.2) + t * (0.55 + strength * 0.7));
    const y = H * (0.08 + hash2(i, 9.4) * 0.8);
    const inset = cam.cockpit ? 0.1 : 0.015;
    const xEdge = side < 0 ? W * inset : W * (1 - inset);
    const x = xEdge + side * -1 * phase * W * 0.21;
    const len = W * 0.038 * (0.5 + strength) * (1 - phase * 0.5);
    ctx.strokeStyle = 'rgba(245,238,255,' + (0.3 * strength * (1 - phase)).toFixed(3) + ')';
    ctx.lineWidth = 2; ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x - side * len, y + (y - H / 2) * 0.06); ctx.stroke();
  }
}

function drawLowDust(ctx, W, H, state) {
  const p = state.plane;
  const alt = p.y - groundY(p.x, p.z);
  if (alt > 26 || (p.speed || 0) < 12) return;
  const t = state.t || 0;
  const strength = clamp(1 - alt / 26, 0, 1);
  for (let i = 0; i < 26; i++) {
    const phase = wrap01(hash2(i, 63.1) + t * 0.85);
    const side = hash2(i, 4.7) > 0.5 ? 1 : -1;
    const x = W / 2 + side * (W * 0.1 + phase * W * 0.42);
    const y = H * (0.78 + hash2(i, 8.2) * 0.2) - phase * H * 0.05;
    const r = 8 + phase * 42;
    ctx.fillStyle = 'rgba(232,190,140,' + (0.13 * strength * (1 - phase)).toFixed(3) + ')'; ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
  }
}

function drawVignette(ctx, W, H, state) {
  const grade = ctx.createLinearGradient(0, 0, 0, H);
  grade.addColorStop(0, 'rgba(38,28,84,0.14)');
  grade.addColorStop(0.55, 'rgba(255,140,70,0.05)');
  grade.addColorStop(1, 'rgba(30,18,44,0.16)');
  ctx.fillStyle = grade;
  ctx.fillRect(0, 0, W, H);
  const v = ctx.createRadialGradient(W / 2, H * 0.46, H * 0.42, W / 2, H * 0.5, W * 0.72);
  v.addColorStop(0, 'rgba(12,8,26,0)');
  v.addColorStop(0.78, 'rgba(12,8,26,0.12)');
  v.addColorStop(1, 'rgba(12,8,26,0.42)');
  ctx.fillStyle = v;
  ctx.fillRect(0, 0, W, H);
}

// entry

export function drawScene(ctx, W, H, state) {
  setupCamera(W, H, state);
  ctx.save();
  const rot = -cam.rollRad * 0.35;
  if (Math.abs(rot) > 0.001) {
    ctx.translate(W / 2, H / 2);
    ctx.rotate(rot);
    ctx.scale(1.09, 1.09);
    ctx.translate(-W / 2, -H / 2);
  }
  drawSky(ctx, W, H, state);
  drawClouds(ctx, W, H, state);
  drawMountains(ctx, W, H, state);
  drawBirds(ctx, W, H, state);
  drawTerrain(ctx, W, H, state);
  drawRiver(ctx, W, H, state);
  drawRoadAndRail(ctx, W, H, state);
  drawTownLights(ctx, W, H, state);
  drawTrees(ctx, W, H, state);
  drawWindTurbines(ctx, W, H, state);
  drawLighthouse(ctx, W, H, state);
  drawDropTargets(ctx, W, H, state);
  drawRunway(ctx, W, H, state);
  drawRings(ctx, W, H, state);
  if (!cam.cockpit) drawPlaneShadow(ctx, W, H, state);
  ctx.restore();
  // Plane, crate and cockpit frame stay fixed to the screen while the
  if (cam.cockpit) {
    drawFallingCargo(ctx, W, H, state);
    drawCockpit(ctx, W, H, state);
  } else {
    drawPlaneChase(ctx, W, H, state);
    drawFallingCargo(ctx, W, H, state);
  }
  drawSpeedStreaks(ctx, W, H, state);
  drawLowDust(ctx, W, H, state);
  drawVignette(ctx, W, H, state);
}
