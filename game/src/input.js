// EMBER VALE — Dusk Courier: keyboard, mouse and touch input.
// Arcade convention: ArrowUp / W climbs, ArrowDown / S descends,
// so the first five seconds need exactly one obvious input.

const HELP_LINES = [
  '← → or A / D — bank and turn',
  '↑ / W — climb    ↓ / S — descend',
  'Shift / Ctrl — throttle up / down',
  'Space — drop cargo (also starts)',
  'Enter or click — start / fly again',
  'C — chase / cockpit camera',
  'B / X — air brake (hold)    P — pause',
  'M — sound on / off    R — restart',
  'Drag with mouse or finger to steer',
];

// Keys whose browser defaults would scroll the page mid-flight.
const PREVENT_DEFAULT_CODES = new Set([
  'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space',
]);

function clamp(value, low, high) {
  return Math.min(high, Math.max(low, value));
}

// createInput(canvas): returns the live input object consumed by
// updateGame. Held controls are axes/booleans; one-shot presses are
// queued in input.actions (a Set) for the simulation to consume.
export function createInput(canvas) {
  const held = new Set();

  const input = {
    rollAxis: 0, // -1 bank left .. +1 bank right
    pitchAxis: 0, // -1 descend .. +1 climb (positive climbs)
    throttleAxis: 0, // -1 throttle down .. +1 throttle up
    brake: false,
    boost: false,
    actions: new Set(),
    helpLines: HELP_LINES.slice(),
    pointerActive: false,
  };

  // Drag steering state: offset from where the press began.
  let dragStartX = 0;
  let dragStartY = 0;
  let dragRoll = 0;
  let dragPitch = 0;
  let dragging = false;

  function refreshAxes() {
    let roll = 0;
    let pitch = 0;
    let throttle = 0;
    if (held.has('ArrowLeft') || held.has('KeyA')) roll -= 1;
    if (held.has('ArrowRight') || held.has('KeyD')) roll += 1;
    if (held.has('ArrowUp') || held.has('KeyW')) pitch += 1;
    if (held.has('ArrowDown') || held.has('KeyS')) pitch -= 1;
    if (held.has('ShiftLeft') || held.has('ShiftRight')) throttle += 1;
    if (held.has('ControlLeft') || held.has('ControlRight')) throttle -= 1;

    // An active drag overrides the keyboard stick while it lasts.
    if (dragging) {
      roll = dragRoll;
      pitch = dragPitch;
    }

    input.rollAxis = clamp(roll, -1, 1);
    input.pitchAxis = clamp(pitch, -1, 1);
    input.throttleAxis = clamp(throttle, -1, 1);
    input.brake = held.has('KeyB') || held.has('KeyX');
    input.boost = held.has('ShiftLeft') || held.has('ShiftRight');
  }

  function queueActionForKey(code) {
    switch (code) {
      case 'Space':
        input.actions.add('drop');
        break;
      case 'Enter':
        input.actions.add('start');
        break;
      case 'KeyC':
        input.actions.add('camera');
        break;
      case 'KeyP':
      case 'Escape':
        input.actions.add('pause');
        break;
      case 'KeyM':
        input.actions.add('mute');
        break;
      case 'KeyR':
        input.actions.add('restart');
        break;
      default:
        break;
    }
  }

  function onKeyDown(event) {
    if (PREVENT_DEFAULT_CODES.has(event.code)) event.preventDefault();
    if (event.repeat) return;
    held.add(event.code);
    queueActionForKey(event.code);
    refreshAxes();
  }

  function onKeyUp(event) {
    held.delete(event.code);
    refreshAxes();
  }

  function onBlur() {
    // Losing focus must never leave a stuck stick or throttle.
    held.clear();
    dragging = false;
    input.pointerActive = false;
    refreshAxes();
  }

  function pointerPosition(event) {
    if (event.touches && event.touches.length > 0) {
      return { x: event.touches[0].clientX, y: event.touches[0].clientY };
    }
    return { x: event.clientX, y: event.clientY };
  }

  function onPointerDown(event) {
    const pos = pointerPosition(event);
    dragging = true;
    input.pointerActive = true;
    dragStartX = pos.x;
    dragStartY = pos.y;
    dragRoll = 0;
    dragPitch = 0;
    // A plain click/tap also means "start" on title and debrief.
    input.actions.add('start');
    refreshAxes();
    if (event.preventDefault) event.preventDefault();
  }

  function onPointerMove(event) {
    if (!dragging) return;
    const pos = pointerPosition(event);
    // 140 px of drag is full stick; dragging up climbs, down descends.
    dragRoll = clamp((pos.x - dragStartX) / 140, -1, 1);
    dragPitch = clamp((dragStartY - pos.y) / 140, -1, 1);
    refreshAxes();
    if (event.preventDefault) event.preventDefault();
  }

  function onPointerUp() {
    dragging = false;
    input.pointerActive = false;
    dragRoll = 0;
    dragPitch = 0;
    refreshAxes();
  }

  const keyTarget = typeof window !== 'undefined' ? window : canvas;
  if (keyTarget && keyTarget.addEventListener) {
    keyTarget.addEventListener('keydown', onKeyDown);
    keyTarget.addEventListener('keyup', onKeyUp);
    keyTarget.addEventListener('blur', onBlur);
  }
  if (canvas && canvas.addEventListener) {
    canvas.addEventListener('mousedown', onPointerDown);
    canvas.addEventListener('mousemove', onPointerMove);
    canvas.addEventListener('mouseup', onPointerUp);
    canvas.addEventListener('mouseleave', onPointerUp);
    canvas.addEventListener('touchstart', onPointerDown, { passive: false });
    canvas.addEventListener('touchmove', onPointerMove, { passive: false });
    canvas.addEventListener('touchend', onPointerUp);
    canvas.addEventListener('touchcancel', onPointerUp);
  }

  // detach(): remove every listener, for clean teardown in tests.
  input.detach = function detach() {
    if (keyTarget && keyTarget.removeEventListener) {
      keyTarget.removeEventListener('keydown', onKeyDown);
      keyTarget.removeEventListener('keyup', onKeyUp);
      keyTarget.removeEventListener('blur', onBlur);
    }
    if (canvas && canvas.removeEventListener) {
      canvas.removeEventListener('mousedown', onPointerDown);
      canvas.removeEventListener('mousemove', onPointerMove);
      canvas.removeEventListener('mouseup', onPointerUp);
      canvas.removeEventListener('mouseleave', onPointerUp);
      canvas.removeEventListener('touchstart', onPointerDown);
      canvas.removeEventListener('touchmove', onPointerMove);
      canvas.removeEventListener('touchend', onPointerUp);
      canvas.removeEventListener('touchcancel', onPointerUp);
    }
  };

  refreshAxes();
  return input;
}

export { HELP_LINES };
