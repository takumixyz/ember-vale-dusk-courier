// Ember Vale — Dusk Courier: entry point and main loop.
//
// Wiring only. Simulation lives in flight.js, drawing in render.js/hud.js,
// controls in input.js, synthesized sound in audio.js. This module owns the
// canvas, the clock, screenshot ("shot") mode, and the event drain.
//
// Shot mode (?shot=cover|cockpit|cargo|landing) renders one fixed frame
// forever: the simulation never advances, so screenshots are byte-stable.
// Normal mode runs the game with a clamped timestep.

import { createGameState, startGame, updateGame } from './flight.js';
import { createInput } from './input.js';
import { drawScene } from './render.js';
import { drawHud, drawTitle, drawDebrief, drawPaused } from './hud.js';
import { createAudio } from './audio.js';

const GAME_TITLE = 'Ember Vale — Dusk Courier';
const KNOWN_SHOTS = new Set(['cover', 'cockpit', 'cargo', 'landing']);
const MAX_DT = 0.033; // seconds; a hitching tab slows the game, never teleports it
const STATUS_INTERVAL_MS = 600; // aria-live updates are throttled hard

const app = {
  canvas: null,
  ctx: null,
  input: null,
  audio: null,
  state: null,
  shot: null,
  width: 0, // CSS pixels; the backing store may be denser
  height: 0,
  dpr: 1,
  lastTime: 0,
  lastStatusAt: 0,
  lastStatusText: '',
  ready: false,
};

// Read ?shot= from the query string. Unknown values are ignored (normal
// play); a seed parameter, if present, is accepted and ignored — the course
// is hand-laid, so every pilot flies the same valley.
export function shotFromQuery(search) {
  const params = new URLSearchParams(search || '');
  const shot = params.get('shot');
  return KNOWN_SHOTS.has(shot) ? shot : null;
}

// Size the backing store for the display, capping density at 2 so a 4K
// screen does not quadruple the fill cost of a 2D canvas game. All drawing
// code works in CSS pixels; drawFrame installs the scale transform.
export function resizeCanvas() {
  const { canvas } = app;
  if (!canvas) return;
  app.dpr = Math.min(2, Math.max(1, window.devicePixelRatio || 1));
  app.width = Math.max(320, Math.floor(window.innerWidth));
  app.height = Math.max(240, Math.floor(window.innerHeight));
  canvas.width = Math.round(app.width * app.dpr);
  canvas.height = Math.round(app.height * app.dpr);
  canvas.style.width = `${app.width}px`;
  canvas.style.height = `${app.height}px`;
}

// Drain one-shot event names the simulation queued this tick into audio.
// 'mute' is special: flight.js owns state.muted, so we sync the audio graph
// to it instead of toggling twice. Everything else is a sound cue.
export function handleEvents(state) {
  if (!state || !Array.isArray(state.events) || state.events.length === 0) return;
  const events = state.events.splice(0, state.events.length);
  for (const name of events) {
    if (name === 'mute') {
      if (app.audio && app.audio.muted !== Boolean(state.muted)) app.audio.toggleMute();
    } else if (app.audio) {
      app.audio.playEvent(name);
    }
  }
}

// After a crash or a finished run, Enter/R (the restart/start actions)
// rebuilds a fresh state in place. Checked before updateGame so the action
// is seen even if the simulation clears the set during its tick.
function maybeRestart() {
  const { state, input } = app;
  if (!state || !input) return false;
  if (state.mode !== 'debrief' && state.mode !== 'crashed') return false;
  if (!input.actions.has('restart') && !input.actions.has('start')) return false;
  const wasMuted = Boolean(state.muted);
  app.state = createGameState(null);
  app.state.muted = wasMuted;
  input.actions.clear();
  startGame(app.state);
  if (app.audio) app.audio.playEvent('click');
  return true;
}

// Keep the polite live region roughly current for screen readers without
// chattering every frame. Only writes when the summary actually changed.
function updateStatusLine(now) {
  if (now - app.lastStatusAt < STATUS_INTERVAL_MS) return;
  app.lastStatusAt = now;
  const el = document.getElementById('status');
  const s = app.state;
  if (!el || !s) return;
  const plane = s.plane || {};
  const text =
    `${GAME_TITLE}. Mode ${s.mode}. Score ${Math.round(s.score || 0)}. ` +
    `Rings ${s.ringsHit || 0}. Cargo delivered ${s.dropsHit || 0}. ` +
    `Altitude ${Math.max(0, Math.round(plane.y || 0))} metres, ` +
    `speed ${Math.round(plane.speed || 0)} knots.` +
    (s.message ? ` ${s.message}` : '');
  if (text !== app.lastStatusText) {
    app.lastStatusText = text;
    el.textContent = text;
  }
}

// One frame of drawing, shared by shot mode and normal play. The scene is
// always drawn (title and debrief sit over the living valley), then the HUD,
// then whichever overlay the current mode calls for.
export function drawFrame() {
  const { ctx, state, width, height } = app;
  if (!ctx || !state || width === 0) return;
  ctx.setTransform(app.dpr, 0, 0, app.dpr, 0, 0);
  drawScene(ctx, width, height, state);
  drawHud(ctx, width, height, state);
  if (state.mode === 'title') drawTitle(ctx, width, height, state);
  else if (state.mode === 'debrief' || state.mode === 'crashed') drawDebrief(ctx, width, height, state);
  else if (state.mode === 'paused') drawPaused(ctx, width, height, state);
  if (!app.ready) {
    app.ready = true;
    document.body.dataset.ready = '1';
    if (app.shot) document.body.dataset.shot = app.shot;
    document.title = app.shot ? `${GAME_TITLE} — ${app.shot}` : GAME_TITLE;
  }
}

// The rAF loop. In shot mode it redraws the identical frame (state.t never
// moves) so a screenshot taken at any moment is the same picture. In normal
// mode it steps the simulation with a clamped dt, drains events to audio,
// keeps the engine/wind mix following the plane, and draws.
export function frameLoop(now) {
  requestAnimationFrame(frameLoop);
  if (!app.lastTime) app.lastTime = now;
  const dt = Math.min(MAX_DT, Math.max(0, (now - app.lastTime) / 1000));
  app.lastTime = now;

  if (app.shot) {
    drawFrame();
    return;
  }

  maybeRestart();
  updateGame(app.state, app.input, dt);
  handleEvents(app.state);
  if (app.audio) app.audio.update(app.state);
  drawFrame();
  updateStatusLine(now);
}

// Browsers only allow audio after a user gesture, so the graph is built (or
// resumed) on the first key press or pointer contact — which is also the
// first input a pilot makes, so the engine is there from the first second.
const SCROLL_KEYS = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', ' ']);

function armAudioOnGesture() {
  const start = () => {
    if (app.audio) app.audio.ensureStarted();
    // A click anywhere should land keyboard focus back on the canvas, so
    // the next arrow key steers the plane instead of scrolling the page.
    if (app.canvas && document.activeElement !== app.canvas) {
      app.canvas.focus({ preventScroll: true });
    }
  };
  window.addEventListener('pointerdown', start, { passive: true });
  window.addEventListener('touchstart', start, { passive: true });
  window.addEventListener('keydown', (event) => {
    if (SCROLL_KEYS.has(event.key)) event.preventDefault();
    start();
  });
}

// A hidden tab should not accumulate a giant first dt on return; the clamp
// already bounds it, but resetting the clock keeps the resume seamless.
function armVisibilityReset() {
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) app.lastTime = 0;
  });
}

export function bootGame() {
  const canvas = document.getElementById('game');
  if (!canvas) return;
  app.canvas = canvas;
  app.ctx = canvas.getContext('2d');
  app.shot = shotFromQuery(window.location.search);
  app.audio = createAudio();
  app.state = createGameState(app.shot);
  if (!app.shot) {
    app.input = createInput(canvas);
    armAudioOnGesture();
    armVisibilityReset();
  } else {
    // Screenshot runs are silent and input-free by construction.
    app.state.muted = true;
  }
  resizeCanvas();
  window.addEventListener('resize', resizeCanvas);
  window.addEventListener('orientationchange', resizeCanvas);
  canvas.focus({ preventScroll: true });
  requestAnimationFrame(frameLoop);
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bootGame, { once: true });
  } else {
    bootGame();
  }
}
