import { useEffect, useRef, useState } from 'react';

const reducedMotion = () =>
  typeof window !== 'undefined' &&
  window.matchMedia &&
  window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/* Letras sueltas que entran en 3D con retardo escalonado (mismo efecto del Login).
   El span interior es el que salta en hover. */
export function PopChars({ text, start = 0, step = 30, offset = 0, accentFrom = -1 }) {
  return (
    <span aria-hidden className="fx-pop">
      {[...String(text)].map((ch, i) =>
        ch === ' '
          ? <span key={i} className="fx-space"> </span>
          : (
            <span key={i} className="fx-ch" style={{ animationDelay: `${start + (offset + i) * step}ms`, '--i': offset + i }}>
              <span className={`fx-chi${accentFrom >= 0 && i >= accentFrom ? ' is-accent' : ''}`}>{ch}</span>
            </span>
          )
      )}
    </span>
  );
}

/* Número que cuenta hasta su valor. Acepta "$12.50", "3/100 +10%", 7, etc.:
   anima el primer número que encuentre y conserva prefijo, sufijo y decimales. */
export function CountUp({ value, duration = 900 }) {
  const text = String(value ?? '');
  const m = text.match(/^(\D*)(\d+(?:\.\d+)?)([\s\S]*)$/);
  const target = m ? parseFloat(m[2]) : 0;
  const decimals = m && m[2].includes('.') ? m[2].split('.')[1].length : 0;
  const [shown, setShown] = useState(m && !reducedMotion() ? 0 : target);
  const from = useRef(0);

  useEffect(() => {
    if (!m) return undefined;
    if (reducedMotion()) { setShown(target); return undefined; }
    const a = from.current;
    const t0 = performance.now();
    let raf;
    const tick = (now) => {
      const p = Math.min(1, (now - t0) / duration);
      const e = p === 1 ? 1 : 1 - Math.pow(2, -10 * p); // easeOutExpo
      setShown(a + (target - a) * e);
      if (p < 1) raf = requestAnimationFrame(tick);
      else from.current = target;
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [target, duration]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!m) return <>{text}</>;
  return <>{m[1]}{shown.toFixed(decimals)}{m[3]}</>;
}

/* Inclinación 3D de las tarjetas .cs-kpi según el puntero + brillo que sigue al cursor.
   Se pone en el contenedor: <div {...kpiTilt}>. Solo con mouse, nunca en táctil. */
const MAX_TILT = 9;
export const kpiTilt = {
  onPointerMove(e) {
    if (e.pointerType !== 'mouse' || reducedMotion()) return;
    const card = e.target.closest?.('.cs-kpi');
    if (!card || !e.currentTarget.contains(card)) return;
    const r = card.getBoundingClientRect();
    const px = (e.clientX - r.left) / r.width;
    const py = (e.clientY - r.top) / r.height;
    card.classList.add('is-tilting');
    card.style.setProperty('--ry', `${((px - 0.5) * 2 * MAX_TILT).toFixed(2)}deg`);
    card.style.setProperty('--rx', `${((0.5 - py) * 2 * MAX_TILT).toFixed(2)}deg`);
    card.style.setProperty('--mx', `${(px * 100).toFixed(1)}%`);
    card.style.setProperty('--my', `${(py * 100).toFixed(1)}%`);
  },
  onPointerOut(e) {
    const card = e.target.closest?.('.cs-kpi');
    if (!card || card.contains(e.relatedTarget)) return;
    card.classList.remove('is-tilting');
    card.style.setProperty('--rx', '0deg');
    card.style.setProperty('--ry', '0deg');
  },
};
