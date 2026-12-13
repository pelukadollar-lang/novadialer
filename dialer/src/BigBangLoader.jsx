import { useEffect, useRef } from 'react';

/**
 * BigBangLoader — pantalla de carga con una explosión estilo "Big Bang"
 * en la temática del panel (negro + naranja incandescente).
 * Todo autocontenido (canvas + estilos inline) para no depender de index.css.
 */
export default function BigBangLoader() {
  const canvasRef = useRef(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    let raf;
    let w = 0;
    let h = 0;
    let dpr = 1;

    const resize = () => {
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      w = canvas.width = Math.floor(window.innerWidth * dpr);
      h = canvas.height = Math.floor(window.innerHeight * dpr);
      canvas.style.width = window.innerWidth + 'px';
      canvas.style.height = window.innerHeight + 'px';
    };
    resize();
    window.addEventListener('resize', resize);

    const palette = [
      '#fff6df', '#ffe1a1', '#ffc061', '#ffa63d',
      '#ff7a18', '#ff5a00', '#ff3d00', '#f97316',
    ];
    const CX = () => w / 2;
    const CY = () => h / 2;

    let particles = [];
    let rings = [];
    let beams = [];
    let stars = [];
    let coreFlash = 0;
    let lastBang = -1e9;

    // estrellas de fondo (sensación tecnológica / espacial)
    const initStars = () => {
      stars = [];
      const n = Math.round((w * h) / (14000 * dpr));
      for (let i = 0; i < n; i++) {
        stars.push({
          x: Math.random() * w,
          y: Math.random() * h,
          r: (Math.random() * 1.2 + 0.2) * dpr,
          a: Math.random() * 0.5 + 0.1,
          tw: Math.random() * 0.02 + 0.004,
          ph: Math.random() * Math.PI * 2,
        });
      }
    };
    initStars();

    const bang = (now) => {
      lastBang = now;
      coreFlash = 1;

      // partículas
      const N = 300;
      for (let i = 0; i < N; i++) {
        const a = Math.random() * Math.PI * 2;
        const sp = (Math.random() ** 2) * (10 * dpr) + 0.4 * dpr;
        particles.push({
          x: CX(), y: CY(),
          vx: Math.cos(a) * sp,
          vy: Math.sin(a) * sp,
          life: 1,
          decay: 0.006 + Math.random() * 0.02,
          size: (Math.random() * 2.4 + 0.5) * dpr,
          color: palette[(Math.random() * palette.length) | 0],
        });
      }
      // ondas de choque
      rings.push({ r: 0, life: 1, speed: (3.4 + Math.random()) * dpr, wobble: Math.random() });
      rings.push({ r: 0, life: 1, speed: (6.2 + Math.random() * 1.5) * dpr, wobble: Math.random() });
      // rayos de luz
      const B = 10;
      for (let i = 0; i < B; i++) {
        beams.push({
          ang: Math.random() * Math.PI * 2,
          len: 0,
          maxLen: (Math.random() * 0.35 + 0.35) * Math.min(w, h),
          grow: (Math.random() * 22 + 26) * dpr,
          life: 1,
        });
      }
    };

    const frame = (now) => {
      // rastro / motion-blur oscuro con tinte cálido
      ctx.globalCompositeOperation = 'source-over';
      ctx.fillStyle = 'rgba(6,4,6,0.26)';
      ctx.fillRect(0, 0, w, h);

      // estrellas
      ctx.globalCompositeOperation = 'lighter';
      for (const s of stars) {
        s.ph += s.tw;
        const a = s.a * (0.6 + 0.4 * Math.sin(s.ph));
        ctx.beginPath();
        ctx.fillStyle = `rgba(255,190,120,${a})`;
        ctx.arc(s.x, s.y, s.r, 0, 7);
        ctx.fill();
      }

      // re-explosión periódica
      if (now - lastBang > 2600) bang(now);

      // núcleo incandescente
      coreFlash *= 0.93;
      const coreR = (150 + coreFlash * 320) * dpr;
      const cg = ctx.createRadialGradient(CX(), CY(), 0, CX(), CY(), coreR);
      cg.addColorStop(0, `rgba(255,236,190,${0.30 + coreFlash * 0.65})`);
      cg.addColorStop(0.35, `rgba(255,140,30,${0.12 + coreFlash * 0.4})`);
      cg.addColorStop(1, 'rgba(255,80,0,0)');
      ctx.fillStyle = cg;
      ctx.beginPath();
      ctx.arc(CX(), CY(), coreR, 0, 7);
      ctx.fill();

      // rayos de luz
      beams = beams.filter((b) => b.life > 0);
      for (const b of beams) {
        b.len = Math.min(b.maxLen, b.len + b.grow);
        b.life -= 0.02;
        const ex = CX() + Math.cos(b.ang) * b.len;
        const ey = CY() + Math.sin(b.ang) * b.len;
        const g = ctx.createLinearGradient(CX(), CY(), ex, ey);
        g.addColorStop(0, `rgba(255,180,80,${Math.max(b.life, 0) * 0.55})`);
        g.addColorStop(1, 'rgba(255,90,0,0)');
        ctx.strokeStyle = g;
        ctx.lineWidth = 2 * dpr;
        ctx.beginPath();
        ctx.moveTo(CX(), CY());
        ctx.lineTo(ex, ey);
        ctx.stroke();
      }

      // ondas de choque
      rings = rings.filter((r) => r.life > 0);
      for (const r of rings) {
        r.r += r.speed;
        r.life -= 0.011;
        ctx.beginPath();
        ctx.arc(CX(), CY(), r.r, 0, 7);
        ctx.strokeStyle = `rgba(255,150,50,${Math.max(r.life, 0) * 0.5})`;
        ctx.lineWidth = (1.5 + r.wobble) * dpr;
        ctx.stroke();
      }

      // partículas (chispas)
      particles = particles.filter((p) => p.life > 0);
      for (const p of particles) {
        p.vx *= 0.975;
        p.vy *= 0.975;
        p.x += p.vx;
        p.y += p.vy;
        p.life -= p.decay;
        ctx.globalAlpha = Math.max(p.life, 0);
        ctx.fillStyle = p.color;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size, 0, 7);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = 'source-over';

      raf = requestAnimationFrame(frame);
    };

    bang(performance.now());
    raf = requestAnimationFrame(frame);

    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', resize);
    };
  }, []);

  return (
    <div style={{ position: 'fixed', inset: 0, background: '#060406', zIndex: 99999, overflow: 'hidden' }}>
      <style>{`
        @keyframes csbbTitle {
          0%,100% { transform: scale(1);   filter: drop-shadow(0 0 22px rgba(255,110,0,0.55)); }
          50%     { transform: scale(1.045); filter: drop-shadow(0 0 40px rgba(255,140,20,0.9)); }
        }
        @keyframes csbbDot { 0%,80%,100% { opacity:0.25; transform:translateY(0);} 40%{opacity:1; transform:translateY(-3px);} }
        @keyframes csbbBar { 0%{transform:translateX(-100%);} 100%{transform:translateX(300%);} }
        .cs-bb-title {
          font-family: ui-sans-serif, system-ui, "Segoe UI", Roboto, sans-serif;
          font-size: clamp(38px, 9vw, 92px);
          font-weight: 900;
          letter-spacing: -1px;
          background: linear-gradient(180deg,#FFD79A 0%,#FF8A1E 45%,#FF5200 75%,#FF7A2E 100%);
          -webkit-background-clip: text; background-clip: text;
          -webkit-text-fill-color: transparent; color: transparent;
          animation: csbbTitle 2.6s ease-in-out infinite;
        }
        .cs-bb-sub {
          margin-top: 14px; display:flex; align-items:center; gap:8px;
          font-family: ui-sans-serif, system-ui, "Segoe UI", Roboto, sans-serif;
          font-size: 14px; font-weight: 600; letter-spacing: 0.18em; text-transform: uppercase;
          color: rgba(255,180,110,0.85);
        }
        .cs-bb-sub .d { width:6px; height:6px; border-radius:50%; background:#ff7a18; box-shadow:0 0 8px rgba(255,120,20,0.9); animation: csbbDot 1.2s infinite; }
        .cs-bb-sub .d:nth-child(2){ animation-delay:.15s; }
        .cs-bb-sub .d:nth-child(3){ animation-delay:.3s; }
        .cs-bb-barwrap { margin-top:22px; width:min(240px,60vw); height:3px; border-radius:3px; background:rgba(255,120,30,0.12); overflow:hidden; }
        .cs-bb-bar { width:35%; height:100%; border-radius:3px; background:linear-gradient(90deg,transparent,#ff7a18,#ffd27a,#ff7a18,transparent); animation: csbbBar 1.3s cubic-bezier(.5,.1,.4,.9) infinite; }
      `}</style>
      <canvas ref={canvasRef} style={{ position: 'absolute', inset: 0, display: 'block' }} />
      <div style={{ position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', pointerEvents: 'none', textAlign: 'center', padding: 16 }}>
        <div className="cs-bb-title">NovaDialer</div>
        <div className="cs-bb-sub">
          <span className="d" /><span className="d" /><span className="d" />
          &nbsp;Cargando
        </div>
        <div className="cs-bb-barwrap"><div className="cs-bb-bar" /></div>
      </div>
    </div>
  );
}
