// Ember Vale — Dusk Courier: fully synthesized audio, zero assets.
//
// A sawtooth engine with a prop-chop LFO, filtered-noise wind that follows
// airspeed, and a small family of one-shot cues (ring chime, cargo whoosh,
// splash, alarm, landing rumble, crash). Everything is guarded: if WebAudio
// is missing or blocked, the game simply flies silent.
//
// The graph is built lazily on the first user gesture (ensureStarted),
// because browsers refuse to start an AudioContext before one.

const MASTER_LEVEL = 0.9;
const ENGINE_BASE_HZ = 46; // idle putter of a small flat-four
const ENGINE_SPAN_HZ = 118; // added at full throttle
const RAMP = 0.08; // seconds; short smoothing so parameter steps don't click

function clamp(value, lo, hi) {
  return Math.min(hi, Math.max(lo, value));
}

export function createAudio() {
  let ctx = null;
  let master = null;
  let noiseBuffer = null;
  let engine = null; // { osc, sub, filter, gain, lfo, lfoGain }
  let wind = null; // { source, filter, gain }
  let muted = false;
  let started = false;

  // --- graph construction -------------------------------------------------

  function makeNoiseBuffer() {
    const seconds = 2;
    const buffer = ctx.createBuffer(1, ctx.sampleRate * seconds, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    let last = 0;
    for (let i = 0; i < data.length; i += 1) {
      // Slightly pinked white noise: less hiss, more air.
      const white = Math.random() * 2 - 1;
      last = last * 0.72 + white * 0.28;
      data[i] = last * 2.4;
    }
    return buffer;
  }

  function buildEngine() {
    const osc = ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.value = ENGINE_BASE_HZ;
    const sub = ctx.createOscillator();
    sub.type = 'triangle';
    sub.frequency.value = ENGINE_BASE_HZ / 2;
    const subGain = ctx.createGain();
    subGain.gain.value = 0.5;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 420;
    filter.Q.value = 1.1;
    const gain = ctx.createGain();
    gain.gain.value = 0;
    // Prop chop: an LFO wobbling the engine gain at blade-pass rate.
    const lfo = ctx.createOscillator();
    lfo.type = 'sine';
    lfo.frequency.value = 11;
    const lfoGain = ctx.createGain();
    lfoGain.gain.value = 0;
    lfo.connect(lfoGain);
    lfoGain.connect(gain.gain);
    osc.connect(filter);
    sub.connect(subGain);
    subGain.connect(filter);
    filter.connect(gain);
    gain.connect(master);
    osc.start();
    sub.start();
    lfo.start();
    return { osc, sub, filter, gain, lfo, lfoGain };
  }

  function buildWind() {
    const source = ctx.createBufferSource();
    source.buffer = noiseBuffer;
    source.loop = true;
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = 640;
    filter.Q.value = 0.55;
    const gain = ctx.createGain();
    gain.gain.value = 0;
    source.connect(filter);
    filter.connect(gain);
    gain.connect(master);
    source.start();
    return { source, filter, gain };
  }

  function ensureStarted() {
    try {
      if (!ctx) {
        const Ctor = window.AudioContext || window.webkitAudioContext;
        if (!Ctor) return false;
        ctx = new Ctor();
        master = ctx.createGain();
        master.gain.value = muted ? 0 : MASTER_LEVEL;
        // A gentle limiter after the master gain: engine + wind + a crash
        // burst can sum past full scale, and clipped synthesis sounds broken
        // rather than loud. The compressor keeps peaks civilised.
        const limiter = ctx.createDynamicsCompressor();
        limiter.threshold.value = -14;
        limiter.knee.value = 18;
        limiter.ratio.value = 8;
        limiter.attack.value = 0.004;
        limiter.release.value = 0.18;
        master.connect(limiter);
        limiter.connect(ctx.destination);
        noiseBuffer = makeNoiseBuffer();
        engine = buildEngine();
        wind = buildWind();
        started = true;
      }
      if (ctx.state === 'suspended') ctx.resume();
      return true;
    } catch (err) {
      return false; // silent flight beats a crashed game
    }
  }

  // --- continuous mix -------------------------------------------------------

  // Follow the plane: pitch and loudness from throttle, wind from airspeed,
  // prop chop from rpm. Title/debrief keep a quiet idle under the overlay.
  function update(state) {
    if (!started || !ctx || !state || !state.plane) return;
    try {
      if (typeof state.muted === 'boolean' && state.muted !== muted) setMuted(state.muted);
      const plane = state.plane;
      const throttle = clamp(plane.throttle || 0, 0, 1);
      const speed = clamp(plane.speed || 0, 0, 220);
      const quiet = state.mode === 'title' || state.mode === 'debrief' || state.mode === 'paused';
      const dead = state.mode === 'crashed' || (plane.fuel !== undefined && plane.fuel <= 0);
      const t = ctx.currentTime;
      const hz = ENGINE_BASE_HZ + throttle * ENGINE_SPAN_HZ + speed * 0.22;
      engine.osc.frequency.setTargetAtTime(hz, t, RAMP);
      engine.sub.frequency.setTargetAtTime(hz / 2, t, RAMP);
      engine.filter.frequency.setTargetAtTime(340 + throttle * 980 + speed * 2.2, t, RAMP);
      const level = dead ? 0 : (0.028 + throttle * 0.085) * (quiet ? 0.45 : 1);
      engine.gain.gain.setTargetAtTime(level, t, RAMP);
      engine.lfo.frequency.setTargetAtTime(9 + throttle * 24, t, RAMP);
      engine.lfoGain.gain.setTargetAtTime(level * 0.55, t, RAMP);
      const windLevel = clamp((speed - 18) / 150, 0, 1) * 0.14 * (quiet ? 0.5 : 1);
      wind.gain.gain.setTargetAtTime(windLevel, t, RAMP);
      wind.filter.frequency.setTargetAtTime(420 + speed * 6.5, t, RAMP);
    } catch (err) {
      /* a torn-down context must never break the frame loop */
    }
  }

  // --- one-shot helpers -----------------------------------------------------

  function tone(options) {
    if (!started || muted) return;
    try {
      const { type = 'sine', from, to, at = 0, dur = 0.25, level = 0.16 } = options;
      const t0 = ctx.currentTime + at;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(from, t0);
      if (to && to !== from) osc.frequency.exponentialRampToValueAtTime(Math.max(20, to), t0 + dur);
      gain.gain.setValueAtTime(0, t0);
      gain.gain.linearRampToValueAtTime(level, t0 + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
      osc.connect(gain);
      gain.connect(master);
      osc.start(t0);
      osc.stop(t0 + dur + 0.05);
    } catch (err) {
      /* ignore */
    }
  }

  function noiseBurst(options) {
    if (!started || muted) return;
    try {
      const {
        at = 0, dur = 0.4, level = 0.2, type = 'lowpass',
        from = 1200, to = 240, q = 0.8,
      } = options;
      const t0 = ctx.currentTime + at;
      const source = ctx.createBufferSource();
      source.buffer = noiseBuffer;
      source.loop = true;
      source.playbackRate.value = 0.85 + Math.random() * 0.3;
      const filter = ctx.createBiquadFilter();
      filter.type = type;
      filter.Q.value = q;
      filter.frequency.setValueAtTime(from, t0);
      filter.frequency.exponentialRampToValueAtTime(Math.max(40, to), t0 + dur);
      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0, t0);
      gain.gain.linearRampToValueAtTime(level, t0 + Math.min(0.03, dur * 0.2));
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
      source.connect(filter);
      filter.connect(gain);
      gain.connect(master);
      source.start(t0);
      source.stop(t0 + dur + 0.05);
    } catch (err) {
      /* ignore */
    }
  }

  // --- named cues -----------------------------------------------------------

  function playRing() {
    // Two bright sine notes, a fifth apart: unmistakably "through".
    tone({ from: 880, dur: 0.34, level: 0.15 });
    tone({ from: 1318.5, at: 0.09, dur: 0.42, level: 0.13 });
    tone({ from: 1760, at: 0.09, dur: 0.3, level: 0.045 });
  }

  function playMiss() {
    tone({ type: 'square', from: 196, to: 147, dur: 0.32, level: 0.055 });
    tone({ type: 'triangle', from: 98, to: 82, dur: 0.36, level: 0.09 });
  }

  function playDrop() {
    // Cargo leaving the hatch: a falling whoosh.
    noiseBurst({ dur: 0.65, level: 0.16, type: 'bandpass', from: 1500, to: 320, q: 1.4 });
    tone({ type: 'sine', from: 520, to: 210, dur: 0.5, level: 0.035 });
  }

  function playSplash() {
    noiseBurst({ dur: 0.55, level: 0.2, type: 'lowpass', from: 2400, to: 380 });
    noiseBurst({ at: 0.08, dur: 0.4, level: 0.1, type: 'bandpass', from: 900, to: 500, q: 2 });
  }

  function playThud() {
    tone({ type: 'sine', from: 92, to: 44, dur: 0.28, level: 0.3 });
    noiseBurst({ dur: 0.22, level: 0.16, type: 'lowpass', from: 700, to: 140 });
  }

  function playDelivered() {
    tone({ from: 659.25, dur: 0.22, level: 0.13 });
    tone({ from: 987.77, at: 0.11, dur: 0.34, level: 0.13 });
    playThud();
  }

  function playAlarm() {
    for (let i = 0; i < 2; i += 1) {
      tone({ type: 'square', from: 1174.7, at: i * 0.18, dur: 0.11, level: 0.05 });
    }
  }

  function playLand() {
    // Wheels on grass/dirt: a low rolling rumble that settles.
    noiseBurst({ dur: 0.9, level: 0.2, type: 'lowpass', from: 520, to: 120 });
    tone({ type: 'sine', from: 70, to: 40, dur: 0.7, level: 0.16 });
    noiseBurst({ at: 0.12, dur: 0.5, level: 0.07, type: 'bandpass', from: 300, to: 180, q: 1.2 });
  }

  function playCrash() {
    noiseBurst({ dur: 1.1, level: 0.42, type: 'lowpass', from: 3200, to: 90 });
    tone({ type: 'sawtooth', from: 220, to: 36, dur: 0.9, level: 0.14 });
    noiseBurst({ at: 0.15, dur: 0.7, level: 0.2, type: 'bandpass', from: 700, to: 160, q: 0.7 });
  }

  function playClick() {
    tone({ type: 'triangle', from: 740, to: 620, dur: 0.07, level: 0.07 });
  }

  function playStart() {
    // Engine catching: a rising blip under the real engine spool-up.
    tone({ type: 'sawtooth', from: 58, to: 132, dur: 0.55, level: 0.05 });
    playClick();
  }

  function playWin() {
    const notes = [523.25, 659.25, 783.99, 1046.5];
    notes.forEach((hz, i) => tone({ from: hz, at: i * 0.13, dur: 0.5, level: 0.12 }));
  }

  function playBoost() {
    noiseBurst({ dur: 0.5, level: 0.1, type: 'bandpass', from: 500, to: 1700, q: 1.1 });
  }

  const CUES = {
    ring: playRing,
    'ring-hit': playRing,
    checkpoint: playRing,
    miss: playMiss,
    'ring-miss': playMiss,
    drop: playDrop,
    'cargo-drop': playDrop,
    splash: playSplash,
    thud: playThud,
    hit: playThud,
    delivered: playDelivered,
    delivery: playDelivered,
    'cargo-delivered': playDelivered,
    alarm: playAlarm,
    warning: playAlarm,
    land: playLand,
    landing: playLand,
    touchdown: playLand,
    crash: playCrash,
    click: playClick,
    start: playStart,
    restart: playStart,
    win: playWin,
    complete: playWin,
    finished: playWin,
    boost: playBoost,
  };

  function playEvent(name) {
    if (!started || muted || typeof name !== 'string') return;
    const cue = CUES[name];
    if (cue) cue();
  }

  // --- mute -----------------------------------------------------------------

  function setMuted(next) {
    muted = Boolean(next);
    if (ctx && master) {
      try {
        master.gain.setTargetAtTime(muted ? 0 : MASTER_LEVEL, ctx.currentTime, 0.03);
      } catch (err) {
        /* ignore */
      }
    }
    return muted;
  }

  function toggleMute() {
    return setMuted(!muted);
  }

  return {
    ensureStarted,
    update,
    playEvent,
    toggleMute,
    get muted() {
      return muted;
    },
  };
}
