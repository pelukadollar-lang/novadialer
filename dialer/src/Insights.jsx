import { useEffect, useMemo, useState } from 'react';
import { API } from './api';

const DAYS = 14;

/* Suaviza una serie de puntos con curvas de Bézier (Catmull-Rom → cúbica) */
function smoothPath(pts) {
  if (pts.length < 2) return '';
  let d = `M ${pts[0][0]} ${pts[0][1]}`;
  for (let i = 0; i < pts.length - 1; i += 1) {
    const p0 = pts[i - 1] || pts[i];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[i + 2] || p2;
    const c1x = p1[0] + (p2[0] - p0[0]) / 6;
    const c1y = p1[1] + (p2[1] - p0[1]) / 6;
    const c2x = p2[0] - (p3[0] - p1[0]) / 6;
    const c2y = p2[1] - (p3[1] - p1[1]) / 6;
    d += ` C ${c1x.toFixed(1)} ${c1y.toFixed(1)}, ${c2x.toFixed(1)} ${c2y.toFixed(1)}, ${p2[0]} ${p2[1]}`;
  }
  return d;
}

const dayKey = (offset) => new Date(Date.now() - offset * 86400000).toISOString().slice(0, 10);
const dayLabel = (key) => {
  const [, m, d] = key.split('-');
  return `${d}/${m}`;
};

/* ── Gráfica de llamadas por día (datos reales de /reports/calls-by-day) ── */
export function CallsChart({ token }) {
  const [rows, setRows] = useState(null); // null = cargando

  useEffect(() => {
    if (!token) return undefined;
    let cancelled = false;
    fetch(`${API}/reports/calls-by-day?days=${DAYS}`, { headers: { Authorization: `Bearer ${token}` } })
      .then((r) => (r.ok ? r.json() : { rows: [] }))
      .then((data) => { if (!cancelled) setRows(data.rows || []); })
      .catch(() => { if (!cancelled) setRows([]); });
    return () => { cancelled = true; };
  }, [token]);

  const series = useMemo(() => {
    const byDay = new Map((rows || []).map((r) => [String(r.day).slice(0, 10), Number(r.calls) || 0]));
    return Array.from({ length: DAYS }, (_, i) => {
      const key = dayKey(DAYS - 1 - i);
      return { key, value: byDay.get(key) || 0 };
    });
  }, [rows]);

  const total = series.reduce((a, s) => a + s.value, 0);
  const today = series[series.length - 1]?.value || 0;
  const peak = Math.max(...series.map((s) => s.value), 0);
  const W = 600;
  const H = 190;
  const top = 18;
  const bottom = 12;
  const max = Math.max(peak, 4);
  const pts = series.map((s, i) => [
    Math.round((i * W) / (DAYS - 1)),
    Math.round(H - bottom - (s.value / max) * (H - top - bottom)),
  ]);
  const line = smoothPath(pts);
  const area = line ? `${line} L ${W} ${H} L 0 ${H} Z` : '';

  return (
    <section className="cs-card cs-insight cs-insight-chart">
      <div className="cs-section-head">
        <h3>Llamadas por día</h3>
        <span className="cs-stage-pill">Últimos {DAYS} días</span>
      </div>

      {rows === null ? (
        <div className="cs-skel cs-skel-chart" aria-label="Cargando gráfica" />
      ) : (
        <>
          <div className="cs-chart-readout">
            <div><strong>{total}</strong><span>en {DAYS} días</span></div>
            <div><strong>{today}</strong><span>hoy</span></div>
            <div><strong>{peak}</strong><span>máximo diario</span></div>
          </div>
          <div className="cs-chart">
            <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Llamadas por día, ${total} en total`}>
              <defs>
                <linearGradient id="csChartFill" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#f97316" stopOpacity="0.45" />
                  <stop offset="70%" stopColor="#7f1d1d" stopOpacity="0.14" />
                  <stop offset="100%" stopColor="#000" stopOpacity="0" />
                </linearGradient>
              </defs>
              {[0.25, 0.5, 0.75].map((g) => (
                <line key={g} className="cs-chart-grid" x1="0" x2={W} y1={H - bottom - g * (H - top - bottom)} y2={H - bottom - g * (H - top - bottom)} vectorEffect="non-scaling-stroke" />
              ))}
              {area && <path className="cs-chart-area" d={area} fill="url(#csChartFill)" />}
              {line && <path className="cs-chart-line" d={line} pathLength="1" fill="none" />}
              {series.map((s, i) => (
                <g key={s.key} className="cs-chart-col">
                  <rect x={pts[i][0] - W / DAYS / 2} y="0" width={W / DAYS} height={H} fill="transparent">
                    <title>{`${dayLabel(s.key)}: ${s.value} llamada${s.value === 1 ? '' : 's'}`}</title>
                  </rect>
                  <line className="cs-chart-guide" x1={pts[i][0]} x2={pts[i][0]} y1="0" y2={H} vectorEffect="non-scaling-stroke" />
                  <circle className="cs-chart-dot" cx={pts[i][0]} cy={pts[i][1]} r="4" />
                </g>
              ))}
            </svg>
            {total === 0 && <div className="cs-chart-empty">Sin llamadas en los últimos {DAYS} días</div>}
          </div>
          <div className="cs-chart-axis" aria-hidden>
            {[0, 3, 6, 9, 13].map((i) => <span key={i}>{dayLabel(series[i].key)}</span>)}
          </div>
        </>
      )}
    </section>
  );
}

/* ── Línea de tiempo de hoy: llamadas por hora (hora local) ── */
export function DayTimeline({ calls, loaded }) {
  const now = new Date();
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  const buckets = Array.from({ length: 24 }, () => 0);
  (calls || []).forEach((c) => {
    const t = new Date(c.created_at);
    if (t >= start) buckets[t.getHours()] += 1;
  });
  const total = buckets.reduce((a, b) => a + b, 0);
  const max = Math.max(...buckets, 1);
  const hour = now.getHours();

  return (
    <section className="cs-card cs-insight cs-insight-timeline">
      <div className="cs-section-head">
        <h3>Hoy, hora por hora</h3>
        <span className="cs-stage-pill">{loaded ? `${total} llamada${total === 1 ? '' : 's'}` : '…'}</span>
      </div>
      {!loaded ? (
        <div className="cs-skel cs-skel-timeline" aria-label="Cargando" />
      ) : (
        <>
          <div className="cs-timeline" role="img" aria-label={`${total} llamadas hoy`}>
            {buckets.map((n, h) => (
              <div key={h} className={`cs-timeline-col${h === hour ? ' is-now' : ''}${h > hour ? ' is-future' : ''}`} title={`${String(h).padStart(2, '0')}:00 — ${n} llamada${n === 1 ? '' : 's'}`}>
                <span className="cs-timeline-bar" style={{ height: n ? `${12 + (n / max) * 88}%` : '4px' }} data-has={n ? '1' : '0'} />
              </div>
            ))}
          </div>
          <div className="cs-timeline-axis" aria-hidden>
            <span>00</span><span>06</span><span>12</span><span>18</span><span>24</span>
          </div>
          {total === 0 && <p className="cs-stage-note">Todavía no hay llamadas hoy.</p>}
        </>
      )}
    </section>
  );
}

/* ── Llamada en vivo: temporizador + costo ESTIMADO con tu tarifa ── */
const fmtTime = (sec) => `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`;
const fmtPhone = (num) => {
  const d = String(num || '').replace(/\D/g, '');
  if (d.length === 11 && d[0] === '1') return `+1 (${d.slice(1, 4)}) ${d.slice(4, 7)}-${d.slice(7)}`;
  if (d.length === 10) return `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}`;
  return num || '—';
};

export function LiveCallCard({ session, ratePerMin }) {
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    const start = new Date(session.created_at).getTime();
    const tick = () => setElapsed(Math.max(0, Math.floor((Date.now() - start) / 1000)));
    tick();
    const t = setInterval(tick, 1000);
    return () => clearInterval(t);
  }, [session.created_at]);

  // Cobro por segundo exacto (tarifa/60 × segundos), desde que el destino contesta
  const estimate = elapsed * (Number(ratePerMin || 0) / 60);

  return (
    <section className="cs-card cs-stage-card cs-live-card" aria-live="polite">
      <div className="cs-section-head">
        <h3>Llamada en vivo</h3>
        <span className="cs-live-tag"><span className="cs-live-dot" />{session.status === 'calling' ? 'Llamando' : 'En curso'}</span>
      </div>
      <div className="cs-live-number">{fmtPhone(session.destination)}</div>
      <div className="cs-live-grid">
        <div><span>Duración</span><strong>{fmtTime(elapsed)}</strong></div>
      </div>
    </section>
  );
}
