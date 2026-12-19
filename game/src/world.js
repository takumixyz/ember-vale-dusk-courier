// EMBER VALE — Dusk Courier: world geography and course layout.
// Deterministic: every function here is a pure function of position,
// so the valley, river, fields and mountains are identical every run.

const TAU = Math.PI * 2;

// ---------------------------------------------------------------------
// Deterministic hashing and value noise
// ---------------------------------------------------------------------

// hash01(a, b): stable pseudo-random value in [0, 1) for integer lattice
// coordinates. Uses integer mixing so results never depend on Math.random.
export function hash01(a, b) {
  let h = (Math.imul(a | 0, 374761393) + Math.imul(b | 0, 668265263)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

function smoothstep(edge0, edge1, value) {
  const t = Math.min(1, Math.max(0, (value - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

function clamp(value, low, high) {
  return Math.min(high, Math.max(low, value));
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

// Bilinear value noise over a square lattice of the given cell size.
function valueNoise(x, z, cellSize) {
  const gx = x / cellSize;
  const gz = z / cellSize;
  const ix = Math.floor(gx);
  const iz = Math.floor(gz);
  const fx = gx - ix;
  const fz = gz - iz;
  const sx = fx * fx * (3 - 2 * fx);
  const sz = fz * fz * (3 - 2 * fz);
  const corner00 = hash01(ix, iz);
  const corner10 = hash01(ix + 1, iz);
  const corner01 = hash01(ix, iz + 1);
  const corner11 = hash01(ix + 1, iz + 1);
  return lerp(lerp(corner00, corner10, sx), lerp(corner01, corner11, sx), sz);
}

// Fractal noise: a few octaves of value noise, result roughly in [0, 1].
function fractalNoise(x, z, baseCell) {
  let total = 0;
  let weight = 0;
  let amplitude = 1;
  let cell = baseCell;
  for (let octave = 0; octave < 4; octave += 1) {
    total += valueNoise(x + octave * 131.7, z - octave * 57.3, cell) * amplitude;
    weight += amplitude;
    amplitude *= 0.5;
    cell *= 0.5;
  }
  return total / weight;
}

// ---------------------------------------------------------------------
// Valley and river centerlines
// ---------------------------------------------------------------------

// valleyCenter(z): the winding centerline of the coastal valley.
// Three layered sine waves give a gentle S-curve with ~420 m amplitude
// so the course keeps turning without ever folding back on itself.
export function valleyCenter(z) {
  return (
    Math.sin(z * 0.00042) * 420 +
    Math.sin(z * 0.00113 + 1.7) * 150 +
    Math.sin(z * 0.0029 + 0.4) * 42
  );
}

// riverCenter(z): the river threads the valley floor, offset east of the
// centerline and meandering on its own shorter wavelength.
export function riverCenter(z) {
  return valleyCenter(z) + 180 + Math.sin(z * 0.0016 + 2.1) * 70;
}

// Direction the valley runs at a given z, as a heading in degrees
// (0 = +z / north, positive turns toward +x / east). Used by the
// title-screen autopilot and for placing course features.
export function valleyHeading(z) {
  const ahead = valleyCenter(z + 120);
  const behind = valleyCenter(z - 120);
  return (Math.atan2(ahead - behind, 240) * 180) / Math.PI;
}

// ---------------------------------------------------------------------
// Terrain height
// ---------------------------------------------------------------------

// Lake segment: a broad sheet of water floods the valley floor here.
export const LAKE = { zStart: 10200, zEnd: 12400, halfWidth: 430 };

// terrainHeight(x, z): ground elevation in metres.
// Flat valley floor near the centerline, foothills beyond ~520 m,
// then proper mountains past 700 m rising to a few hundred metres.
// The runway shelf and town sites are flattened so landings and
// cargo targets sit on level ground.
export function terrainHeight(x, z) {
  const offset = Math.abs(x - valleyCenter(z));

  // Valley floor: gentle undulation only, kept below flight altitudes.
  const floorRoll = fractalNoise(x, z, 900) * 14 - 4;
  let height = Math.max(0, floorRoll) * smoothstep(180, 520, offset);

  // Foothills and mountain walls on both sides of the valley.
  const foothill = smoothstep(520, 1050, offset);
  const mountain = smoothstep(700, 2100, offset);
  const ridgeNoise = fractalNoise(x * 1.4 + 5000, z * 1.4, 1100);
  height += foothill * foothill * 90;
  height += mountain * mountain * (260 + ridgeNoise * 340);

  // Far headlands close the valley behind the start and past the runway.
  height += smoothstep(-400, -2200, z) * 180;
  height += smoothstep(26200, 28400, z) * 160 * smoothstep(0, 900, offset);

  // Lake basin dips below water level so the shoreline reads clearly.
  const lakeBand =
    smoothstep(LAKE.zStart - 500, LAKE.zStart + 300, z) *
    (1 - smoothstep(LAKE.zEnd - 300, LAKE.zEnd + 500, z));
  const lakeShore = 1 - smoothstep(LAKE.halfWidth - 160, LAKE.halfWidth + 120, offset);
  height = lerp(height, -6, lakeBand * lakeShore);

  // Flatten the runway shelf: a level bench at 12 m.
  const runwayDx = Math.abs(x - COURSE.runway.x);
  const runwayDz = Math.abs(z - (COURSE.runway.z + COURSE.runway.length / 2));
  const runwayBlend =
    (1 - smoothstep(90, 320, runwayDx)) * (1 - smoothstep(900, 1250, runwayDz));
  height = lerp(height, 12, runwayBlend);

  // Flatten each town site to a gentle plateau.
  for (const town of COURSE.towns) {
    const dx = x - town.x;
    const dz = z - town.z;
    const distance = Math.sqrt(dx * dx + dz * dz);
    const blend = 1 - smoothstep(town.radius * 0.8, town.radius * 1.9, distance);
    if (blend > 0) height = lerp(height, 10, blend * 0.92);
  }

  return height;
}

// ---------------------------------------------------------------------
// Ground cover classification
// ---------------------------------------------------------------------

// groundKind(x, z): what the renderer should paint at this spot.
// Kinds: 'field' | 'meadow' | 'forest' | 'sand' | 'water' | 'town' | 'rock'
export function groundKind(x, z) {
  const center = valleyCenter(z);
  const offset = Math.abs(x - center);
  const height = terrainHeight(x, z);

  // Towns first: rooftops and streets inside the town radius.
  for (const town of COURSE.towns) {
    const dx = x - town.x;
    const dz = z - town.z;
    if (dx * dx + dz * dz < town.radius * town.radius) return 'town';
  }

  // Lake water, then its sandy shoreline ring.
  const inLakeBand = z > LAKE.zStart - 200 && z < LAKE.zEnd + 200;
  if (inLakeBand && offset < LAKE.halfWidth) {
    if (height < 1.5) return 'water';
    if (height < 5) return 'sand';
  }

  // The river ribbon, with pale banks either side.
  const riverDistance = Math.abs(x - riverCenter(z));
  if (riverDistance < 34 && height < 26) return 'water';
  if (riverDistance < 52 && height < 26) return 'sand';

  // High ground turns to bare rock; snowy look is the renderer's job.
  if (height > 300) return 'rock';
  if (height > 210 && hash01(Math.floor(x / 140), Math.floor(z / 140)) > 0.45) {
    return 'rock';
  }

  // Forest climbs the foothills and clusters in noise patches.
  const forestNoise = fractalNoise(x + 9000, z, 700);
  if (offset > 560 && forestNoise > 0.38) return 'forest';
  if (forestNoise > 0.66 && offset > 300) return 'forest';

  // Patchwork fields on the valley floor: big rectangular plots, each
  // with its own hash so the renderer can vary crop colours per plot.
  if (offset < 560 && height < 60) {
    const plotHash = hash01(Math.floor((x + 4000) / 260), Math.floor(z / 340));
    if (plotHash > 0.34) return 'field';
    return 'meadow';
  }

  return 'meadow';
}

// ---------------------------------------------------------------------
// Course layout: rings, cargo drops, towns, lighthouse, runway
// ---------------------------------------------------------------------

function ringAt(z, offsetX, y, radius, label) {
  return { z, x: valleyCenter(z) + offsetX, y, r: radius, label };
}

function dropAt(z, offsetX, radius, label) {
  return { z, x: valleyCenter(z) + offsetX, r: radius, label };
}

function townAt(z, offsetX, name, radius) {
  return { z, x: valleyCenter(z) + offsetX, name, radius };
}

// The courier route: ten rings threading the valley at dusk, three
// cargo drops over the far towns, then a northbound runway landing.
// Ring offsets alternate so the pilot banks left and right in turn.
export const COURSE = {
  length: 26000,

  rings: [
    ringAt(1400, -60, 170, 72, 'Harbor Gate'),
    ringAt(3000, 150, 150, 68, 'Mill Bend'),
    ringAt(4700, -190, 190, 66, 'Pine Shelf'),
    ringAt(6400, 230, 130, 64, 'River Elbow'),
    ringAt(8100, -120, 215, 62, 'Ember Rise'),
    ringAt(9800, 90, 160, 62, 'Lake Approach'),
    ringAt(11600, -230, 120, 60, 'Still Water'),
    ringAt(13300, 180, 200, 60, 'Gull Cliff'),
    ringAt(15100, -150, 145, 58, 'Vine Terraces'),
    ringAt(17000, 40, 180, 56, 'Home Stretch'),
  ],

  drops: [
    dropAt(18500, -140, 120, 'Lantern Quay'),
    dropAt(20000, 160, 110, 'Cider Market'),
    dropAt(21500, -60, 100, 'Ferry Steps'),
  ],

  towns: [
    townAt(2600, -330, 'Port Sable', 300),
    townAt(7600, 340, 'Emberford', 320),
    townAt(14200, -360, 'Gullhaven', 300),
    townAt(19800, 120, 'Ciderwick', 340),
  ],

  lighthouse: { z: 12500, x: valleyCenter(12500) + 470 },

  // Runway heading north (heading 0 = +z); threshold at z = 23800,
  // so the strip runs from 23800 to 25300 along the valley floor.
  runway: {
    z: 23800,
    x: valleyCenter(23800),
    length: 1500,
    width: 60,
  },
};

// Convenience lookups used by flight logic and rendering alike.
export function ringByIndex(index) {
  return COURSE.rings[index] || null;
}

export function dropByIndex(index) {
  return COURSE.drops[index] || null;
}

// Distance from a point to the runway centreline segment, plus the
// along-strip position (0 at threshold, length at the far end).
export function runwayPosition(x, z) {
  const along = z - COURSE.runway.z;
  const across = x - COURSE.runway.x;
  return { along, across, onStrip: Math.abs(across) <= COURSE.runway.width / 2 && along >= 0 && along <= COURSE.runway.length };
}

// nearestTown(x, z): closest settlement and its distance, for town
// lights, thermal hints and "over Emberford" style HUD callouts.
export function nearestTown(x, z) {
  let best = null;
  let bestDistance = Infinity;
  for (const town of COURSE.towns) {
    const dx = x - town.x;
    const dz = z - town.z;
    const distance = Math.sqrt(dx * dx + dz * dz);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = town;
    }
  }
  return { town: best, distance: bestDistance };
}

export { clamp, lerp, smoothstep, TAU };
