// EMBER VALE — Dusk Courier: flight model, scoring and game state.
// Arcade handling with honest consequences: stalls bite, fuel runs
// out, hard arrivals bend the aeroplane, gentle ones do not.

import {
  COURSE,
  valleyCenter,
  valleyHeading,
  terrainHeight,
  runwayPosition,
  hash01,
} from './world.js';

// ---------------------------------------------------------------------
// Tuning constants
// ---------------------------------------------------------------------

const MAX_ROLL_DEG = 55; // full-stick bank angle
const MAX_PITCH_DEG = 22; // full-stick climb / descent angle
const STALL_SPEED = 26; // m/s, below this the wing stops flying
const CRUISE_SPEED = 52; // m/s, where a run begins
const MAX_SPEED = 88; // m/s, drag wall in a dive
const MIN_SPEED = 12; // m/s, never quite stops in the air
const TURN_RATE = 26; // deg/s of heading change at full bank, cruise
const FUEL_BURN = 0.3; // fuel units per second at full throttle
const GRAVITY = 9.81;
const RING_POINTS = 1000;
const DROP_POINTS = 1500;
const LOW_PASS_POINTS = 150;
const OUT_OF_BOUNDS_X = 2600; // metres from valley centre before warning
const CEILING_Y = 620; // soft ceiling, thin air up here

function clamp(value, low, high) {
  return Math.min(high, Math.max(low, value));
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function wrapHeading(deg) {
  let wrapped = deg % 360;
  if (wrapped < 0) wrapped += 360;
  return wrapped;
}

// Smallest signed difference from heading a to heading b, in degrees.
function headingDelta(fromDeg, toDeg) {
  let delta = (toDeg - fromDeg) % 360;
  if (delta > 180) delta -= 360;
  if (delta < -180) delta += 360;
  return delta;
}

function headingVector(headingDeg) {
  const rad = (headingDeg * Math.PI) / 180;
  return { x: Math.sin(rad), z: Math.cos(rad) };
}

// ---------------------------------------------------------------------
// Heading helpers for the HUD compass
// ---------------------------------------------------------------------

export function formatHeading(deg) {
  const rounded = Math.round(wrapHeading(deg)) % 360;
  return String(rounded).padStart(3, '0') + '°';
}

const COMPASS_POINTS = [
  'N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE',
  'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW',
];

export function compassPoint(deg) {
  const index = Math.round(wrapHeading(deg) / 22.5) % 16;
  return COMPASS_POINTS[index];
}

// ---------------------------------------------------------------------
// State creation, including posed screenshot scenes
// ---------------------------------------------------------------------

function basePlane() {
  return {
    x: valleyCenter(200),
    y: 170,
    z: 200,
    heading: valleyHeading(200),
    pitch: 0,
    roll: 0,
    speed: CRUISE_SPEED,
    throttle: 0.62,
    fuel: 100,
    hull: 100,
    vy: 0,
    grounded: false,
    propAngle: 0,
  };
}

function baseState() {
  return {
    mode: 'title',
    shot: null,
    t: 0,
    score: 0,
    ringIndex: 0,
    ringsHit: 0,
    ringsMissed: 0,
    dropIndex: 0,
    dropsHit: 0,
    cargo: 3,
    cargoFalling: null,
    message: '',
    messageT: 0,
    banner: '',
    bannerT: 0,
    wind: 0,
    gust: 0,
    camera: 'chase',
    muted: false,
    grade: '',
    endReason: '',
    events: [],
    plane: basePlane(),
    // Internal bookkeeping (not part of the HUD contract).
    stallWarnT: 0,
    lowPassT: 0,
    rolloutT: 0,
    boundsWarnT: 0,
    prevZ: 200,
  };
}

// Pose the aeroplane a set distance before a course feature, aimed at it.
function poseBefore(state, targetX, targetY, targetZ, distance, bankDeg) {
  const plane = state.plane;
  const heading = valleyHeading(targetZ - distance);
  const back = headingVector(heading);
  plane.x = targetX - back.x * distance;
  plane.z = targetZ - back.z * distance;
  plane.y = targetY;
  plane.heading = heading;
  plane.roll = bankDeg;
  plane.pitch = 1.5;
  plane.speed = 54;
  plane.throttle = 0.66;
  state.prevZ = plane.z;
}

// createGameState(shot): fresh run, or a deterministic posed scene for
// screenshots. Shot names: 'cover' | 'cockpit' | 'cargo' | 'landing'.
export function createGameState(shot) {
  const state = baseState();
  state.shot = shot || null;

  if (shot === 'cover') {
    // The hero moment: banked gently, third ring dead ahead, score live.
    const ring = COURSE.rings[2];
    poseBefore(state, ring.x, ring.y + 6, ring.z, 560, -16);
    state.mode = 'flying';
    state.t = 96;
    state.ringIndex = 2;
    state.ringsHit = 2;
    state.score = 2400;
    state.banner = 'EMBER VALE';
    state.bannerT = 4;
    state.message = 'Pine Shelf ring ahead — thread it clean';
    state.messageT = 5;
    state.camera = 'chase';
  } else if (shot === 'cockpit') {
    // Instruments lit, sixth ring filling the windscreen.
    const ring = COURSE.rings[5];
    poseBefore(state, ring.x, ring.y + 2, ring.z, 520, 9);
    state.mode = 'flying';
    state.t = 214;
    state.ringIndex = 5;
    state.ringsHit = 5;
    state.score = 6300;
    state.message = 'Lake Approach — hold her steady';
    state.messageT = 5;
    state.camera = 'cockpit';
  } else if (shot === 'cargo') {
    // Low over the quay, crate already falling toward the marker.
    const drop = COURSE.drops[0];
    poseBefore(state, drop.x, 118, drop.z, 320, -7);
    state.mode = 'flying';
    state.t = 388;
    state.ringIndex = 10;
    state.ringsHit = 9;
    state.ringsMissed = 1;
    state.score = 11250;
    state.dropIndex = 0;
    state.cargo = 2;
    const forward = headingVector(state.plane.heading);
    state.cargoFalling = {
      x: state.plane.x + forward.x * 140,
      y: 66,
      z: state.plane.z + forward.z * 140,
      vx: forward.x * 44,
      vy: -6,
      vz: forward.z * 44,
    };
    state.message = 'Cargo away — Lantern Quay below';
    state.messageT = 5;
    state.camera = 'chase';
  } else if (shot === 'landing') {
    // Final approach: strip dead ahead on heading 000, speed bleeding off.
    // Posed exactly on the extended centreline so the strip fills the
    // frame and a gentle descent touches down on it.
    const runway = COURSE.runway;
    state.plane.x = runway.x;
    state.plane.z = runway.z - 540;
    state.plane.y = 74;
    state.plane.heading = 0;
    state.plane.roll = 3;
    state.prevZ = state.plane.z;
    state.mode = 'flying';
    state.t = 512;
    state.ringIndex = 10;
    state.ringsHit = 10;
    state.dropIndex = 3;
    state.dropsHit = 3;
    state.cargo = 0;
    state.score = 15800;
    state.plane.speed = 41;
    state.plane.throttle = 0.3;
    state.plane.pitch = -3;
    state.plane.fuel = 34;
    state.message = 'Final — Ember Vale strip, wind calm';
    state.messageT = 6;
    state.camera = 'chase';
  } else {
    // Normal start: already airborne over the harbour, title attract mode.
    state.mode = 'title';
    state.banner = 'EMBER VALE';
    state.bannerT = 999;
    state.message = 'Press Enter to take the controls';
    state.messageT = 999;
  }

  return state;
}

export function startGame(state) {
  if (state.mode !== 'title') return;
  state.mode = 'flying';
  state.banner = 'DUSK COURIER';
  state.bannerT = 2.6;
  state.message = 'First ring: Harbor Gate, dead ahead';
  state.messageT = 4.5;
  state.events.push('click');
}

function restartRun(state) {
  const fresh = createGameState(null);
  Object.assign(state, fresh);
  startGame(state);
}

// ---------------------------------------------------------------------
// Messages and banners
// ---------------------------------------------------------------------

function showMessage(state, text, seconds) {
  state.message = text;
  state.messageT = seconds;
}

function showBanner(state, text, seconds) {
  state.banner = text;
  state.bannerT = seconds;
}

function tickTimers(state, dt) {
  if (state.messageT > 0 && state.messageT < 900) state.messageT -= dt;
  if (state.bannerT > 0 && state.bannerT < 900) state.bannerT -= dt;
  state.stallWarnT = Math.max(0, state.stallWarnT - dt);
  state.lowPassT = Math.max(0, state.lowPassT - dt);
  state.boundsWarnT = Math.max(0, state.boundsWarnT - dt);
}

// ---------------------------------------------------------------------
// Wind, gusts and thermals
// ---------------------------------------------------------------------

// updateWind(state, dt): a slow crosswind plus layered sine gusts.
// state.wind is the steady component, state.gust the momentary push,
// both in m/s of lateral drift (positive blows toward +x).
function updateWind(state, dt) {
  const t = state.t;
  state.wind = Math.sin(t * 0.011 + 1.3) * 2.4;
  state.gust =
    Math.sin(t * 0.53) * 1.6 +
    Math.sin(t * 1.31 + 4.0) * 1.1 +
    Math.sin(t * 2.17 + 0.7) * 0.6;
}

// thermalLift(state): rising air over sun-warmed towns and the lake,
// so a careful pilot can trade altitude for speed and back again.
function thermalLift(state) {
  const plane = state.plane;
  let lift = 0;
  for (const town of COURSE.towns) {
    const dx = plane.x - town.x;
    const dz = plane.z - town.z;
    const distSq = dx * dx + dz * dz;
    const reach = town.radius * 1.6;
    if (distSq < reach * reach) {
      lift += 2.6 * (1 - Math.sqrt(distSq) / reach);
    }
  }
  if (plane.z > 10200 && plane.z < 12400 && plane.y < 220) lift += 1.4;
  return lift;
}

// ---------------------------------------------------------------------
// Core flight step
// ---------------------------------------------------------------------

// stepPlane(state, input, dt): attitude, speed, position, fuel, stall.
function stepPlane(state, input, dt) {
  const plane = state.plane;
  const flying = state.mode === 'flying' || state.mode === 'title';

  // Throttle lever: held keys nudge it, boost pins it open.
  if (state.mode === 'flying') {
    plane.throttle = clamp(plane.throttle + input.throttleAxis * dt * 0.55, 0, 1);
    if (input.boost) plane.throttle = clamp(plane.throttle + dt * 1.4, 0, 1);
  }

  // Attitude chases the stick with a little aerodynamic lag.
  const targetRoll = flying ? clamp(input.rollAxis, -1, 1) * MAX_ROLL_DEG : 0;
  let targetPitch = flying ? clamp(input.pitchAxis, -1, 1) * MAX_PITCH_DEG : 0;
  // A stalled wing will not hold the nose up, whatever the stick says.
  if (plane.speed < STALL_SPEED && !plane.grounded) {
    targetPitch = Math.min(targetPitch, -8);
  }
  plane.roll = lerp(plane.roll, targetRoll, 1 - Math.exp(-dt * 3.2));
  plane.pitch = lerp(plane.pitch, targetPitch, 1 - Math.exp(-dt * 2.4));

  // Stall: below flying speed the nose drops whether you ask or not.
  const stalled = plane.speed < STALL_SPEED && !plane.grounded;
  if (stalled) {
    plane.pitch = lerp(plane.pitch, -14, 1 - Math.exp(-dt * 2.0));
    if (state.mode === 'flying' && state.stallWarnT <= 0) {
      state.events.push('alarm');
      showMessage(state, 'STALL — nose down, build speed', 2.2);
      state.stallWarnT = 2.4;
    }
  }

  // Banked flight turns the heading; faster flight turns wider.
  const turnScale = clamp(CRUISE_SPEED / Math.max(plane.speed, 20), 0.55, 1.5);
  plane.heading = wrapHeading(
    plane.heading + (plane.roll / MAX_ROLL_DEG) * TURN_RATE * turnScale * dt,
  );

  // Speed: engine thrust against drag, gravity along the flight path.
  const enginePower = plane.fuel > 0 ? plane.throttle : 0;
  const thrust = enginePower * 8.0;
  const drag = 0.0016 * plane.speed * plane.speed + (input.brake ? 4.5 : 0);
  const gravityAlongPath = -Math.sin((plane.pitch * Math.PI) / 180) * GRAVITY;
  plane.speed = clamp(
    plane.speed + (thrust - drag + gravityAlongPath) * dt,
    MIN_SPEED,
    MAX_SPEED,
  );

  // Fuel burns with throttle; empty tanks mean a glider with opinions.
  if (state.mode === 'flying' && plane.fuel > 0) {
    plane.fuel = Math.max(0, plane.fuel - plane.throttle * FUEL_BURN * dt);
    if (plane.fuel === 0) {
      showMessage(state, 'Tanks dry — glide her home', 4);
      state.events.push('alarm');
    }
  }

  // Move through the air, then let wind and thermals have their say.
  const forward = headingVector(plane.heading);
  const pitchRad = (plane.pitch * Math.PI) / 180;
  const horizontalSpeed = plane.speed * Math.cos(pitchRad);
  let verticalSpeed = plane.speed * Math.sin(pitchRad);
  if (stalled) verticalSpeed -= (STALL_SPEED - plane.speed) * 0.55;
  verticalSpeed += thermalLift(state);
  plane.vy = verticalSpeed;

  plane.x += (forward.x * horizontalSpeed + state.wind + state.gust) * dt;
  plane.z += forward.z * horizontalSpeed * dt;
  plane.y += verticalSpeed * dt;

  // Soft ceiling: thin air gently refuses further climb.
  if (plane.y > CEILING_Y) {
    plane.y = CEILING_Y;
    plane.pitch = Math.min(plane.pitch, 0);
  }

  // Propeller spin follows throttle and airspeed, for the renderer.
  plane.propAngle = (plane.propAngle + dt * (6 + plane.throttle * 46 + plane.speed * 0.12)) % (Math.PI * 2);
}

// Title-screen autopilot: follow the valley, hold altitude, look pretty.
function autopilotInput(state) {
  const plane = state.plane;
  const wanted = valleyHeading(plane.z + 500);
  const error = headingDelta(plane.heading, wanted);
  const targetY = 175 + Math.sin(state.t * 0.24) * 18;
  return {
    rollAxis: clamp(error / 26, -0.7, 0.7),
    pitchAxis: clamp((targetY - plane.y) / 90, -0.5, 0.5),
    throttleAxis: 0,
    brake: false,
    boost: false,
    actions: new Set(),
  };
}

// ---------------------------------------------------------------------
// Rings, cargo, landing, collisions
// ---------------------------------------------------------------------

// checkRings(state): score the next ring when the plane crosses its
// plane. A hit needs the crossing point inside the ring radius.
function checkRings(state) {
  if (state.ringIndex >= COURSE.rings.length) return;
  const ring = COURSE.rings[state.ringIndex];
  const plane = state.plane;
  const crossed = state.prevZ < ring.z && plane.z >= ring.z;
  const flownPast = plane.z > ring.z + 420;
  if (!crossed && !flownPast) return;

  const dx = plane.x - ring.x;
  const dy = plane.y - ring.y;
  const offset = Math.sqrt(dx * dx + dy * dy);
  if (crossed && offset <= ring.r) {
    const centred = 1 - offset / ring.r;
    const points = RING_POINTS + Math.round(centred * 500);
    state.score += points;
    state.ringsHit += 1;
    state.events.push('ring');
    const next = COURSE.rings[state.ringIndex + 1];
    showMessage(
      state,
      ring.label + ' clean +' + points + (next ? ' — next: ' + next.label : ' — rings done, cargo next'),
      3.6,
    );
    if (centred > 0.82) showBanner(state, 'DEAD CENTRE', 1.6);
  } else {
    state.ringsMissed += 1;
    state.events.push('miss');
    showMessage(state, ring.label + ' missed — keep flying, courier', 3.4);
  }
  state.ringIndex += 1;
}

// releaseCargo(state): let one crate go with the plane's velocity.
function releaseCargo(state) {
  if (state.cargo <= 0 || state.cargoFalling) {
    if (state.cargo <= 0) showMessage(state, 'Cargo bay empty', 2.4);
    return;
  }
  const plane = state.plane;
  const forward = headingVector(plane.heading);
  state.cargo -= 1;
  state.cargoFalling = {
    x: plane.x,
    y: plane.y - 3,
    z: plane.z,
    vx: forward.x * plane.speed * 0.92,
    vy: plane.vy - 1,
    vz: forward.z * plane.speed * 0.92,
  };
  state.events.push('drop');
  showMessage(state, 'Cargo away', 2.2);
}

// checkCargo(state, dt): crate ballistics with drag, then the verdict
// against the active drop marker when it reaches the ground.
function checkCargo(state, dt) {
  const crate = state.cargoFalling;
  if (!crate) return;
  crate.vy -= GRAVITY * dt;
  const dragFactor = Math.exp(-dt * 0.55);
  crate.vx *= dragFactor;
  crate.vz *= dragFactor;
  crate.vy = Math.max(crate.vy, -26); // parachute-ish terminal fall
  crate.x += (crate.vx + state.wind * 0.6) * dt;
  crate.y += crate.vy * dt;
  crate.z += crate.vz * dt;

  const ground = terrainHeight(crate.x, crate.z);
  if (crate.y > ground + 1) return;

  const drop = COURSE.drops[state.dropIndex];
  if (drop) {
    const dx = crate.x - drop.x;
    const dz = crate.z - drop.z;
    const distance = Math.sqrt(dx * dx + dz * dz);
    if (distance <= drop.r) {
      const points = DROP_POINTS + Math.round((1 - distance / drop.r) * 500);
      state.score += points;
      state.dropsHit += 1;
      state.events.push('thud');
      showMessage(state, drop.label + ' delivered +' + points, 3.8);
      showBanner(state, 'DELIVERED', 1.8);
    } else if (ground < 1.5) {
      state.events.push('splash');
      showMessage(state, 'Splash — ' + drop.label + ' fishes it out', 3.6);
    } else {
      state.events.push('thud');
      showMessage(state, 'Wide of ' + drop.label + ' by ' + Math.round(distance) + ' m', 3.6);
    }
    state.dropIndex += 1;
    if (state.dropIndex >= COURSE.drops.length) {
      showMessage(state, 'All cargo away — Ember Vale strip ahead, land her', 4.5);
    }
  }
  state.cargoFalling = null;
}

// computeGrade(state): the debrief letter, from rings, drops, hull, fuel.
function computeGrade(state) {
  const ringShare = state.ringsHit / COURSE.rings.length;
  const dropShare = state.dropsHit / COURSE.drops.length;
  const hullShare = state.plane.hull / 100;
  const fuelShare = state.plane.fuel / 100;
  const total = ringShare * 0.45 + dropShare * 0.3 + hullShare * 0.17 + fuelShare * 0.08;
  if (total >= 0.9) return 'S — Dusk Legend';
  if (total >= 0.78) return 'A — Courier First Class';
  if (total >= 0.64) return 'B — Steady Hand';
  if (total >= 0.48) return 'C — Got It There';
  if (total >= 0.32) return 'D — Rough Evening';
  return 'E — The Valley Wins';
}

function finishRun(state, landedWell, reason) {
  state.endReason = reason;
  state.grade = landedWell ? computeGrade(state) : '—';
  if (landedWell) {
    const landingBonus = 2000 + Math.round(state.plane.hull * 10);
    state.score += landingBonus;
    showBanner(state, 'TOUCHDOWN', 3);
    state.events.push('land');
  }
  state.mode = 'debrief';
}

// checkLanding(state, dt): runway arrival, rollout, and the alternative.
// Gentle + aligned + slow enough = landing. Anything else costs hull.
function checkLanding(state, dt) {
  const plane = state.plane;
  const ground = terrainHeight(plane.x, plane.z);
  const clearance = plane.y - ground;
  const spot = runwayPosition(plane.x, plane.z);
  const aligned = Math.abs(headingDelta(plane.heading, 0)) < 24;

  if (plane.grounded) {
    // Rollout: bleed speed, keep her straight, then debrief.
    plane.y = ground + 2.2;
    plane.pitch = lerp(plane.pitch, 0, dt * 3);
    plane.roll = lerp(plane.roll, 0, dt * 3);
    plane.speed = Math.max(0, plane.speed - dt * 7.5);
    state.rolloutT += dt;
    if (plane.speed < 4 || state.rolloutT > 7) {
      finishRun(state, true, 'Landed at Ember Vale strip');
    }
    return true;
  }

  if (clearance > 3.2) return false;

  // Wheels meet the world. Judge the arrival.
  const gentle = plane.vy > -7;
  const slowEnough = plane.speed < 50;
  if (spot.onStrip && aligned && gentle && slowEnough) {
    plane.grounded = true;
    plane.y = ground + 2.2;
    state.rolloutT = 0;
    state.mode = 'landed';
    showMessage(state, 'On the strip — roll her out', 3.5);
    return true;
  }

  if (spot.onStrip && aligned && plane.speed < 58 && plane.vy > -10) {
    // Firm arrival: bent gear, bruised pride, still a landing.
    plane.hull = Math.max(0, plane.hull - 34);
    plane.grounded = true;
    plane.y = ground + 2.2;
    state.rolloutT = 0;
    state.mode = 'landed';
    state.events.push('thud');
    showMessage(state, 'Hard arrival — gear bent, cargo safe', 4);
    return true;
  }

  if (plane.vy > -8 && plane.speed < 46 && Math.abs(plane.roll) < 20) {
    // Forced landing in a field: scrape damage, run ends standing.
    plane.hull = Math.max(0, plane.hull - 22);
    plane.grounded = true;
    plane.speed = Math.min(plane.speed, 18);
    state.mode = 'landed';
    state.rolloutT = 0;
    state.events.push('thud');
    showMessage(state, 'Down in a field — walk the last mile', 4);
    return true;
  }

  crashPlane(state, 'The valley floor arrived too fast');
  return true;
}

function crashPlane(state, reason) {
  state.plane.hull = 0;
  state.mode = 'crashed';
  state.endReason = reason;
  state.grade = '—';
  state.events.push('crash');
  showBanner(state, 'DOWN', 3);
  showMessage(state, reason + ' — press R to fly again', 6);
}

// checkGroundContact(state, dt): mountain walls and steep arrivals
// outside the landing logic above.
function checkGroundContact(state, dt) {
  const plane = state.plane;
  if (plane.grounded) return;
  const ground = terrainHeight(plane.x, plane.z);
  if (plane.y > ground + 2.4) return;
  if (Math.abs(plane.roll) > 34 || plane.vy < -13 || plane.speed > 66) {
    crashPlane(state, 'Clipped the hillside at dusk');
    return;
  }
  checkLanding(state, dt);
}

// checkBounds(state): nudge wandering couriers back toward the valley.
function checkBounds(state) {
  const plane = state.plane;
  const offset = Math.abs(plane.x - valleyCenter(plane.z));
  if (offset > OUT_OF_BOUNDS_X && state.boundsWarnT <= 0) {
    showMessage(state, 'Off route — turn back toward the river lights', 4);
    state.boundsWarnT = 8;
  }
  if (plane.z > COURSE.length + 1600) {
    showMessage(state, 'Past the strip — circle back and land', 4);
    state.boundsWarnT = 8;
  }
}

// checkLowPass(state): small reward for skimming rooftops and water,
// throttled so it cannot be farmed in a single pass.
function checkLowPass(state) {
  const plane = state.plane;
  if (state.lowPassT > 0 || plane.grounded) return;
  const clearance = plane.y - terrainHeight(plane.x, plane.z);
  if (clearance > 6 && clearance < 26 && plane.speed > 44) {
    state.score += LOW_PASS_POINTS;
    state.lowPassT = 14;
    showMessage(state, 'Low pass +' + LOW_PASS_POINTS + ' — the town waves back', 2.8);
  }
}

// ---------------------------------------------------------------------
// Actions and the main update
// ---------------------------------------------------------------------

function handleActions(state, input) {
  for (const action of input.actions) {
    if (action === 'start') {
      if (state.mode === 'title') startGame(state);
      else if (state.mode === 'debrief' || state.mode === 'crashed') restartRun(state);
    } else if (action === 'pause') {
      if (state.mode === 'flying') {
        state.mode = 'paused';
        state.events.push('click');
      } else if (state.mode === 'paused') {
        state.mode = 'flying';
        state.events.push('click');
      }
    } else if (action === 'camera') {
      state.camera = state.camera === 'chase' ? 'cockpit' : 'chase';
      showMessage(state, state.camera === 'cockpit' ? 'Cockpit view' : 'Chase view', 1.8);
      state.events.push('click');
    } else if (action === 'mute') {
      state.muted = !state.muted;
      showMessage(state, state.muted ? 'Sound off' : 'Sound on', 1.8);
    } else if (action === 'drop') {
      if (state.mode === 'flying') releaseCargo(state);
      else if (state.mode === 'title') startGame(state);
    } else if (action === 'restart') {
      restartRun(state);
    }
  }
  input.actions.clear();
}

// updateGame(state, input, dt): advance the whole simulation one step.
// input.actions is a Set of one-shot action strings; it is read and
// cleared here. Held controls arrive as axes and booleans on input.
export function updateGame(state, input, dt) {
  const step = clamp(dt, 0, 0.05);
  if (step <= 0) return;
  handleActions(state, input);
  tickTimers(state, step);

  if (state.mode === 'paused' || state.mode === 'debrief' || state.mode === 'crashed') {
    return;
  }

  state.t += step;
  state.prevZ = state.plane.z;
  updateWind(state, step);

  if (state.mode === 'title') {
    stepPlane(state, autopilotInput(state), step);
    // Keep the attract flight inside the valley forever.
    if (state.plane.z > 9000) {
      state.plane.z = 200;
      state.plane.x = valleyCenter(200);
      state.plane.heading = valleyHeading(200);
      state.plane.roll = 0;
      state.prevZ = 200;
    }
    return;
  }

  if (state.mode === 'landed') {
    const rolloutInput = { ...input, rollAxis: 0, pitchAxis: 0, throttleAxis: -1 };
    stepPlane(state, rolloutInput, step);
    checkLanding(state, step);
    return;
  }

  // mode === 'flying'
  stepPlane(state, input, step);
  checkRings(state);
  checkCargo(state, step);
  checkGroundContact(state, step);
  checkBounds(state);
  checkLowPass(state);

  // Hull failure from accumulated scrapes ends the run where it stands.
  if (state.plane.hull <= 0 && state.mode === 'flying') {
    crashPlane(state, 'The airframe gave up');
  }
}

// Deterministic scenery seed helper re-exported for the renderer.
export { hash01 };
