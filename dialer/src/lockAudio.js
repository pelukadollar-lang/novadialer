/* Sonidos de la cerradura y la verificación, sintetizados con Web Audio (sin archivos externos).
   Necesita un gesto del usuario para arrancar: ensure() se llama en pointerdown. */
let ctx = null;
let burst = null;
let drone = null;

export function ensure() {
  try {
    if (!ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      ctx = new AC();
    }
    if (ctx.state === 'suspended') ctx.resume();
    return ctx;
  } catch { return null; }
}

function clickBurst(c, when, level, pitch) {
  if (!burst) {
    const len = Math.floor(c.sampleRate * 0.003);
    burst = c.createBuffer(1, len, c.sampleRate);
    const d = burst.getChannelData(0);
    for (let k = 0; k < len; k++) d[k] = (Math.random() * 2 - 1) * Math.pow(1 - k / len, 2);
  }
  const modes = [
    { f: 260, g: 0.9, dec: 0.028, q: 3 },
    { f: 900, g: 0.8, dec: 0.018, q: 3.5 },
    { f: 1900, g: 1.0, dec: 0.011, q: 4 },
    { f: 3300, g: 0.5, dec: 0.007, q: 4 },
  ];
  modes.forEach((m) => {
    const src = c.createBufferSource();
    src.buffer = burst;
    const bp = c.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = m.f * pitch;
    bp.Q.value = m.q;
    const g = c.createGain();
    g.gain.setValueAtTime(level * m.g * 3.2, when);
    g.gain.exponentialRampToValueAtTime(0.0008, when + m.dec);
    src.connect(bp); bp.connect(g); g.connect(c.destination);
    src.start(when);
  });
}

/* Un "clic" de rueda: doble golpe metálico seco */
export function tick(retry = true) {
  const c = ensure();
  if (!c) return;
  try {
    if (c.state !== 'running') { if (retry) c.resume().then(() => tick(false)).catch(() => {}); return; }
    const t = c.currentTime;
    const pitch = 1 + (Math.random() - 0.5) * 0.14;
    clickBurst(c, t, 0.95, pitch);
    clickBurst(c, t + 0.026, 0.35, pitch * 1.12);
  } catch { /* sin audio */ }
}

export function beep(freq, when, dur, vol, type) {
  const c = ensure();
  if (!c) return;
  try {
    const t0 = c.currentTime + when;
    const o = c.createOscillator();
    const g = c.createGain();
    o.type = type || 'sine';
    o.frequency.setValueAtTime(freq, t0);
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(vol, t0 + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    o.connect(g); g.connect(c.destination);
    o.start(t0); o.stop(t0 + dur + 0.02);
  } catch { /* sin audio */ }
}

function noise(c, secs) {
  const len = Math.floor(c.sampleRate * secs);
  const buf = c.createBuffer(1, len, c.sampleRate);
  const d = buf.getChannelData(0);
  for (let k = 0; k < len; k++) d[k] = Math.random() * 2 - 1;
  return buf;
}

export function startDrone() {
  const c = ensure();
  if (!c) return;
  try {
    const t = c.currentTime;
    const g = c.createGain();
    const lp = c.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(180, t);
    lp.frequency.linearRampToValueAtTime(900, t + 4.2);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.09, t + 0.6);
    const oscs = [55, 55.8, 110.3].map((f) => {
      const o = c.createOscillator();
      o.type = 'sawtooth';
      o.frequency.setValueAtTime(f, t);
      o.frequency.linearRampToValueAtTime(f * 1.5, t + 4.2);
      o.connect(lp); o.start(t);
      return o;
    });
    lp.connect(g); g.connect(c.destination);
    drone = { g, oscs };
  } catch { /* sin audio */ }
}

export function stopDrone() {
  if (!ctx || !drone) return;
  try {
    const t = ctx.currentTime;
    drone.g.gain.cancelScheduledValues(t);
    drone.g.gain.setValueAtTime(drone.g.gain.value || 0.05, t);
    drone.g.gain.exponentialRampToValueAtTime(0.0001, t + 0.15);
    drone.oscs.forEach((o) => o.stop(t + 0.2));
  } catch { /* sin audio */ }
  drone = null;
}

export function boom() {
  const c = ensure();
  if (!c) return;
  try {
    const t = c.currentTime;
    const src = c.createBufferSource();
    src.buffer = noise(c, 0.4);
    const lp = c.createBiquadFilter();
    lp.type = 'lowpass'; lp.frequency.value = 500;
    const g = c.createGain();
    g.gain.setValueAtTime(1.2, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.35);
    src.connect(lp); lp.connect(g); g.connect(c.destination);
    src.start(t);
    const o = c.createOscillator();
    const og = c.createGain();
    o.frequency.setValueAtTime(150, t);
    o.frequency.exponentialRampToValueAtTime(36, t + 0.45);
    og.gain.setValueAtTime(0.7, t);
    og.gain.exponentialRampToValueAtTime(0.001, t + 0.5);
    o.connect(og); og.connect(c.destination);
    o.start(t); o.stop(t + 0.55);
  } catch { /* sin audio */ }
}

export function whoosh(delay) {
  const c = ensure();
  if (!c) return;
  try {
    const t = c.currentTime + delay;
    const src = c.createBufferSource();
    src.buffer = noise(c, 0.7);
    const bp = c.createBiquadFilter();
    bp.type = 'bandpass'; bp.Q.value = 1.2;
    bp.frequency.setValueAtTime(250, t);
    bp.frequency.exponentialRampToValueAtTime(4000, t + 0.6);
    const g = c.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.5, t + 0.35);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.68);
    src.connect(bp); bp.connect(g); g.connect(c.destination);
    src.start(t);
  } catch { /* sin audio */ }
}

/* Golpe metálico grave del cierre/apertura del candado */
export function thunk() {
  const c = ensure();
  if (!c) return;
  try {
    const t = c.currentTime;
    clickBurst(c, t + 0.02, 1.5, 0.45);
    clickBurst(c, t + 0.09, 0.9, 0.38);
  } catch { /* sin audio */ }
}
