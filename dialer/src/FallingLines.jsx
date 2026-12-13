import { useEffect, useRef } from 'react';

/* Cascada de datos: columnas de trazos rojos cortos que caen a distinta velocidad,
   con cola que se apaga en negro. Un solo canvas fijo detrás del panel; se pausa con la
   pestaña oculta y no se monta con "reducir movimiento". */

const COL_GAP = 34; // separación entre columnas posibles (px)

const rand = (a, b) => a + Math.random() * (b - a);

/* Un flujo: trazos de largo y hueco irregulares, del más reciente (cabeza) al más viejo */
function makeStream(x, h, scatter) {
  const count = Math.round(rand(9, 22));
  const segs = [];
  let span = 0;
  for (let i = 0; i < count; i += 1) {
    const len = Math.round(rand(5, 15));
    const gap = Math.round(rand(5, 13));
    segs.push({ len, offset: span });
    span += len + gap;
  }
  return {
    x,
    segs,
    span,
    speed: rand(60, 190), // px por segundo
    width: Math.random() < 0.25 ? 3 : 2,
    peak: rand(0.55, 0.95),
    y: scatter ? rand(-span, h + span * 0.2) : -rand(10, h * 0.5),
  };
}

/* speed e intensity (1 = calma) se leen en cada frame desde un ref: cambiarlos no reinicia el canvas */
export default function FallingLines({ speed = 1, intensity = 1 }) {
  const ref = useRef(null);
  const tune = useRef({ speed, intensity });
  tune.current = { speed, intensity };

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return undefined;
    const reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)');
    if (reduce && reduce.matches) return undefined;
    const ctx = canvas.getContext('2d');
    if (!ctx) return undefined;

    let w = 0;
    let h = 0;
    let streams = [];
    let raf = 0;
    let last = 0;

    const pickX = () => Math.floor(rand(0, w / COL_GAP)) * COL_GAP + 10;

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      w = window.innerWidth;
      h = window.innerHeight;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const count = Math.max(14, Math.min(48, Math.round(w / 34)));
      streams = Array.from({ length: count }, () => makeStream(pickX(), h, true));
    };

    const frame = (now) => {
      const dt = Math.min(0.05, (now - last) / 1000 || 0);
      last = now;
      ctx.clearRect(0, 0, w, h);
      for (let i = 0; i < streams.length; i += 1) {
        const s = streams[i];
        s.y += s.speed * tune.current.speed * dt;
        if (s.y - s.span > h) {
          streams[i] = makeStream(pickX(), h, false);
          continue;
        }
        // y = posición de la cabeza; los trazos van quedando arriba
        for (let k = 0; k < s.segs.length; k += 1) {
          const seg = s.segs[k];
          const top = s.y - seg.offset - seg.len;
          if (top > h || top + seg.len < 0) continue;
          const t = 1 - seg.offset / s.span; // 1 en la cabeza, 0 en la cola
          const a = Math.min(1, s.peak * t * t * tune.current.intensity);
          // cola roja muy oscura que se funde con el negro; cabeza roja viva
          const r = Math.round(90 + 140 * t);
          const g = Math.round(6 + 26 * t);
          ctx.fillStyle = `rgba(${r}, ${g}, ${g}, ${a})`;
          ctx.fillRect(s.x, top, s.width, seg.len);
        }
        // destello en la cabeza
        ctx.fillStyle = `rgba(255, 120, 110, ${Math.min(1, s.peak * 0.85 * tune.current.intensity)})`;
        ctx.fillRect(s.x, s.y - 3, s.width, 3);
      }
      raf = requestAnimationFrame(frame);
    };

    const start = () => {
      if (raf) return;
      last = performance.now();
      raf = requestAnimationFrame(frame);
    };
    const stop = () => {
      cancelAnimationFrame(raf);
      raf = 0;
    };
    const onVisibility = () => (document.hidden ? stop() : start());

    resize();
    start();
    window.addEventListener('resize', resize);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      stop();
      window.removeEventListener('resize', resize);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  return (
    <canvas
      ref={ref}
      aria-hidden
      style={{
        position: 'fixed',
        inset: 0,
        width: '100%',
        height: '100%',
        zIndex: 0,
        pointerEvents: 'none',
        filter: 'blur(0.8px)',
        WebkitMaskImage: 'linear-gradient(180deg, transparent 0, #000 12%, #000 82%, transparent 100%)',
        maskImage: 'linear-gradient(180deg, transparent 0, #000 12%, #000 82%, transparent 100%)',
      }}
    />
  );
}
