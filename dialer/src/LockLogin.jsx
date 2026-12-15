import { useState, useEffect, useRef, useMemo, memo } from 'react';
import { API } from './api';
import { PACKETS } from './lockData';
import * as snd from './lockAudio';

const HCAPTCHA_SITE_KEY = import.meta.env.VITE_HCAPTCHA_SITE_KEY || 'f1383c4e-0f0a-415c-a1d0-a00a862ef304';
const FACE_ANGLES = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
const STAGE_MS = 820;
const SCENE = '/login-scene.webp';

const LOG_POOL = [
  ['> init secure_handshake --proto=tls1.3', 'c'], ['[ OK ] ECDHE-X25519 key exchange', 'g'], ['> hash(combo) :: sha256 x 210000', 'c'], ['[ OK ] digest 9f3a..c71e :: MATCH', 'g'],
  ['> fingerprint device :: 4F:9A:1C:E0:77', 'c'], ['[ OK ] dispositivo reconocido', 'g'], ['> firewall L7 :: ARMED', 'c'], ['[WARN] 3 sondas externas bloqueadas', 'a'],
  ['> deep packet inspection ...', 'c'], ['[WARN] IP 185.220.x.x en lista negra :: DROP', 'a'], ['[ OK ] 0 intrusiones activas', 'g'], ['> tunnel AES-256-GCM :: negotiating', 'c'],
  ['[ OK ] canal cifrado establecido', 'g'], ['> verify cert chain :: novadialer CA', 'c'], ['[ OK ] certificado válido', 'g'], ['> integrity /kernel /sip /billing', 'c'],
  ['[ OK ] checksum 0xA7F3C21B', 'g'], ['> sign session token :: ed25519', 'c'], ['[ OK ] token firmado', 'g'], ['> unlocking vault ...', 'c'],
];
const STATUS_TEXTS = ['Descifrando combinación…', 'Validando credenciales…', 'Huella del dispositivo…', 'Neutralizando amenazas…', 'Sellando canal cifrado…', 'Acceso concedido'];
const LOG_COLOR = { c: '#67e8f9', g: '#4ade80', a: '#fbbf24' };
const mod10 = (n) => ((n % 10) + 10) % 10;

/* ── Piezas estáticas de la escena (memo: no se redibujan en cada tick) ── */
const Packets = memo(function Packets() {
  return (
    <div style={{ position: 'absolute', inset: 0 }}>
      {PACKETS.map(([path, w, delay, rgb], i) => (
        <div
          key={i}
          className="lk-pk"
          style={{
            offsetPath: `path('${path}')`,
            width: w,
            animationDelay: `calc(var(--spd) * ${delay})`,
            background: `linear-gradient(90deg,rgba(${rgb},0),rgba(${rgb},1))`,
            boxShadow: `0 0 10px 2px rgba(${rgb},0.8)`,
          }}
        />
      ))}
    </div>
  );
});

const BinaryColumns = memo(function BinaryColumns() {
  const cols = useMemo(() => Array.from({ length: 16 }, (_, c) => ({
    left: c * 15,
    dur: (1.7 + ((c * 37) % 17) / 10).toFixed(1),
    bits: Array.from({ length: 52 }, () => (Math.random() < 0.5 ? '0' : '1')),
  })), []);
  return cols.map((col, c) => (
    <div key={c} style={{ position: 'absolute', left: col.left, top: 0 }}>
      <div className="lk-rain" style={{ animationDuration: `${col.dur}s` }}>
        {col.bits.map((b, i) => <span key={i}>{b}<br /></span>)}
      </div>
    </div>
  ));
});

const lockMask = 'radial-gradient(ellipse 235px 215px at 925px 470px,#000 55%,transparent 100%)';
const SceneImg = ({ filter }) => <img src={SCENE} alt="" className="lk-scene-img" style={filter ? { filter } : undefined} />;

function useNetwork() {
  const [net, setNet] = useState('checking');
  useEffect(() => {
    let alive = true;
    const check = async () => {
      if (document.hidden) return;
      try { const r = await fetch(`${API}/ping`, { cache: 'no-store' }); if (alive) setNet(r.ok ? 'online' : 'down'); }
      catch { if (alive) setNet('down'); }
    };
    check();
    const id = setInterval(check, 30000);
    return () => { alive = false; clearInterval(id); };
  }, []);
  return net;
}

export default function LockLogin({ onLogin, onClassic }) {
  const [steps, setSteps] = useState([0, 0, 0, 0, 0, 0]);
  const [spin, setSpin] = useState([false, false, false, false, false, false]);
  const [touched, setTouched] = useState(false);
  const [phase, setPhase] = useState('idle'); // idle | verify | unlock
  const [stage, setStage] = useState(0);
  const [tickN, setTickN] = useState(0);
  const [log, setLog] = useState([]);
  const [error, setError] = useState('');
  const [shake, setShake] = useState(false);
  const [engaged, setEngaged] = useState(false); // las ruedas "salen" de la pantalla y el resto se desenfoca
  const engTimer = useRef(null);
  const [captchaToken, setCaptchaToken] = useState('');
  const [needCaptcha, setNeedCaptcha] = useState(false); // solo tras intentos fallidos
  const capBox = useRef(null);
  const userEl = useRef(null);
  const capWidget = useRef(null);
  const [username, setUsername] = useState('');
  const userRef = useRef('');
  const [k, setK] = useState(() => Math.max(window.innerWidth / 1440, window.innerHeight / 900));
  const net = useNetwork();

  const stepsRef = useRef(steps);
  stepsRef.current = steps;
  const timers = useRef([]);
  const iv = useRef(null);
  const run = useRef({ id: 0, animDone: false, minDone: false, result: null });
  const logIdx = useRef(0);
  const tickRef = useRef(0);
  const captchaRef = useRef('');
  captchaRef.current = captchaToken;

  /* escala de la escena de verificación (cubre toda la pantalla) */
  useEffect(() => {
    const onResize = () => setK(Math.max(window.innerWidth / 1440, window.innerHeight / 900));
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  /* El navegador solo deja sonar el audio tras un gesto real (clic, tecla, toque): la rueda del ratón no cuenta */
  useEffect(() => {
    const unlock = () => snd.ensure();
    const evs = ['pointerdown', 'keydown', 'touchstart', 'mousedown'];
    evs.forEach((e) => window.addEventListener(e, unlock, { passive: true }));
    return () => evs.forEach((e) => window.removeEventListener(e, unlock));
  }, []);

  /* hCaptcha: solo se carga y se muestra cuando el servidor lo exige (tras fallos) */
  useEffect(() => {
    window._hcaptchaCallback = (t) => setCaptchaToken(t);
    window._hcaptchaExpired = () => setCaptchaToken('');
    return () => { delete window._hcaptchaCallback; delete window._hcaptchaExpired; };
  }, []);
  useEffect(() => {
    if (!needCaptcha) return undefined;
    if (!document.getElementById('hcaptcha-script')) {
      const sc = document.createElement('script');
      sc.id = 'hcaptcha-script';
      sc.src = 'https://js.hcaptcha.com/1/api.js?render=explicit';
      sc.async = true; sc.defer = true;
      document.head.appendChild(sc);
    }
    let tries = 0;
    const iv = setInterval(() => {
      tries += 1;
      if (window.hcaptcha && window.hcaptcha.render && capBox.current && capWidget.current === null) {
        try {
          capWidget.current = window.hcaptcha.render(capBox.current, {
            sitekey: HCAPTCHA_SITE_KEY, theme: 'dark',
            callback: (t) => setCaptchaToken(t), 'expired-callback': () => setCaptchaToken(''),
          });
        } catch { /* ya renderizado */ }
        clearInterval(iv);
      } else if (tries > 100) clearInterval(iv);
    }, 100);
    return () => clearInterval(iv);
  }, [needCaptcha]);

  const clearAll = () => {
    timers.current.forEach((t) => clearTimeout(t));
    timers.current = [];
    if (iv.current) { clearInterval(iv.current); iv.current = null; }
    snd.stopDrone();
  };
  useEffect(() => () => { clearAll(); run.current.id += 1; }, []);

  const later = (fn, ms) => { timers.current.push(setTimeout(fn, ms)); };
  const hover = useRef(false);
  const engage = () => { clearTimeout(engTimer.current); setEngaged(true); };
  const release = (ms = 0) => { clearTimeout(engTimer.current); if (ms <= 0) setEngaged(false); else engTimer.current = setTimeout(() => setEngaged(false), ms); };
  useEffect(() => () => clearTimeout(engTimer.current), []);

  const moved = useRef(new Set()); // ruedas que el usuario ya tocó
  const lastTry = useRef('');
  const bump = (i, delta) => {
    if (run.current.id && phase !== 'idle') return;
    moved.current.add(i);
    snd.tick();
    engage(); if (!hover.current) release(2600);
    setSteps((prev) => { const n = prev.slice(); n[i] += delta; return n; });
    setSpin((prev) => { const n = prev.slice(); n[i] = true; return n; });
    setTouched(true);
    setError('');
    setTimeout(() => setSpin((prev) => { const n = prev.slice(); n[i] = false; return n; }), 260);
  };
  const setDigit = (i, d) => {
    moved.current.add(i);
    let delta = mod10(d - stepsRef.current[i]);
    if (delta > 5) delta -= 10;
    if (delta !== 0) bump(i, delta);
  };

  const fail = (msg) => {
    clearAll();
    run.current.id += 1;
    setPhase('idle'); setStage(0); setTickN(0); setLog([]);
    setError(msg);
    setShake(true);
    later(() => setShake(false), 500);
    snd.beep(220, 0, 0.18, 0.12, 'square');
    snd.beep(180, 0.16, 0.22, 0.12, 'square');
    later(() => { try { userEl.current && userEl.current.focus(); } catch { /* */ } }, 60);
    try { if (capWidget.current !== null) window.hcaptcha?.reset(capWidget.current); } catch { /* sin captcha */ }
    setCaptchaToken('');
  };

  const unlock = (r) => {
    if (iv.current) { clearInterval(iv.current); iv.current = null; }
    snd.stopDrone();
    setPhase('unlock'); setStage(5); setTickN(63);
    setLog((l) => l.concat([['[ OK ] ACCESS GRANTED :: sesión autorizada', 'g']]).slice(-11));
    snd.boom(); snd.thunk();
    snd.beep(523, 0.3, 0.6, 0.1, 'triangle');
    snd.beep(784, 0.38, 0.6, 0.1, 'triangle');
    snd.beep(1046, 0.46, 1.0, 0.1, 'triangle');
    snd.whoosh(1.75);
    later(() => onLogin(r.token, r.user, r.accessCodeNew || null), 2300);
  };

  const settle = (id) => {
    const rn = run.current;
    if (rn.id !== id || !rn.result) return;
    if (rn.result.ok) { if (rn.animDone) unlock(rn.result); }
    else if (rn.minDone) { if (rn.result.needCaptcha) setNeedCaptcha(true); fail(rn.result.msg); }
  };

  const startAuth = (code) => {
    clearAll();
    const rn = run.current;
    rn.id += 1; rn.animDone = false; rn.minDone = false; rn.result = null;
    const id = rn.id;
    setPhase('verify'); setStage(0); setTickN(0); setLog([]); setError('');
    logIdx.current = 0; tickRef.current = 0;
    snd.startDrone();
    snd.beep(1400, 0, 0.06, 0.12, 'square');
    snd.beep(1400, 0.09, 0.06, 0.12, 'square');

    iv.current = setInterval(() => {
      tickRef.current += 1;
      const t = tickRef.current;
      setTickN(t);
      if (Math.random() < 0.55) snd.beep(1800 + Math.random() * 2600, 0, 0.025, 0.025, 'square');
      if (t % 3 === 0 && logIdx.current < LOG_POOL.length) {
        const ln = LOG_POOL[logIdx.current++];
        setLog((l) => l.concat([ln]).slice(-11));
      }
    }, 65);

    for (let n = 1; n <= 5; n++) {
      later(() => {
        if (run.current.id !== id) return;
        if (n < 5) {
          setStage(n);
          if (n === 3) { snd.beep(330, 0, 0.16, 0.14, 'sawtooth'); snd.beep(330, 0.2, 0.16, 0.14, 'sawtooth'); }
          else snd.beep(900 + n * 120, 0, 0.07, 0.1, 'square');
        } else { run.current.animDone = true; settle(id); }
      }, STAGE_MS * n);
    }
    later(() => { if (run.current.id === id) { run.current.minDone = true; settle(id); } }, 1700);

    fetch(`${API}/auth/login-code`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: userRef.current.trim(), code, captchaToken: captchaRef.current }),
    })
      .then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (res.ok && data.token && data.user) return { ok: true, token: data.token, user: data.user };
        let msg = data.message || data.error || 'Credenciales incorrectas';
        if (res.status === 429) msg = data.message || 'Demasiados intentos. Espera unos minutos.';
        else if (data.error === 'CAPTCHA_REQUIRED') { msg = 'Completa la verificación de seguridad y vuelve a intentar.'; return { ok: false, msg, needCaptcha: true }; }
        else if (res.status >= 500) msg = 'El servidor está reiniciando, intenta de nuevo en unos segundos.';
        else if (res.status === 401 || data.error === 'BAD_CODE') msg = 'Credenciales incorrectas';
        return { ok: false, msg };
      })
      .catch(() => ({ ok: false, msg: 'El servidor no responde. Intenta en unos segundos.' }))
      .then((r) => { if (run.current.id !== id) return; run.current.result = r; settle(id); });
  };

  /* Entrada automática: usuario escrito + al menos 3 ruedas movidas + 1.5 s sin moverlas
     (las ruedas en 0 no hace falta tocarlas: el código puede llevar ceros).
     No reintenta la misma combinación si ya falló (evita bloquear la cuenta). */
  const [armId, setArmId] = useState(0); // >0 mientras la entrada automática está "armándose"
  useEffect(() => {
    const ready = phase === 'idle' && username.trim() && moved.current.size >= 3 && !(needCaptcha && !captchaRef.current);
    const code = steps.map(mod10).join('');
    const key = username.trim().toLowerCase() + '|' + code;
    if (!ready || key === lastTry.current) { setArmId(0); return undefined; }
    setArmId((n) => n + 1);
    const t = setTimeout(() => { lastTry.current = key; snd.tick(); startAuth(code); setArmId(0); }, 1500);
    return () => clearTimeout(t);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [steps, username, phase, needCaptcha, captchaToken]);

  const onEnter = (e) => {
    if (e && e.preventDefault) e.preventDefault();
    snd.ensure();
    if (phase !== 'idle') return;
    if (!userRef.current.trim()) {
      setError('Escribe tu usuario.');
      setShake(true); later(() => setShake(false), 500);
      snd.beep(220, 0, 0.18, 0.12, 'square');
      return;
    }
    if (needCaptcha && !captchaRef.current) {
      setError('Completa la verificación de seguridad.');
      setShake(true); later(() => setShake(false), 500);
      snd.beep(220, 0, 0.18, 0.12, 'square');
      return;
    }
    lastTry.current = userRef.current.trim().toLowerCase() + '|' + stepsRef.current.map(mod10).join('');
    startAuth(stepsRef.current.map(mod10).join(''));
  };

  /* ── valores derivados (igual que el diseño aprobado) ── */
  const verifying = phase === 'verify';
  const unlocked = phase === 'unlock';
  const spd = unlocked ? 0.45 : Math.max(0.6, 1.9 - stage * 0.28);
  const flowVars = { '--spd': `${spd.toFixed(2)}s`, '--kp': `${Math.max(0.25, 1.1 - stage * 0.17).toFixed(2)}s` };
  const p = unlocked ? 100 : Math.min(99, Math.round((tickN / 63) * 100));
  const hash = useMemo(() => {
    if (unlocked) return 'SESSION KEY LOCKED · OK';
    const hx = '0123456789abcdef';
    let h = '';
    for (let i = 0; i < 48; i++) h += hx[Math.floor(Math.random() * 16)];
    return h;
  }, [tickN, unlocked]); // eslint-disable-line react-hooks/exhaustive-deps
  const threat = unlocked ? '' : (stage >= 3 ? `AMENAZAS BLOQUEADAS: ${Math.min(3, stage - 2 + (tickN % 2))}` : 'AMENAZAS: analizando…');
  const statusText = STATUS_TEXTS[Math.min(stage, 5)];
  const scale = Math.round(k * 1000) / 1000;

  const secureError = !!error;
  const secureText = secureError ? error : 'Conexión cifrada de extremo a extremo';

  return (
    <div className={`lk-root${engaged && phase === 'idle' ? ' lk-engaged' : ''}`} onPointerDown={() => snd.ensure()}>
      <img className="lk-bg" src="/login-bg.jpg" alt="" />
      <div className="lk-dim" aria-hidden />

      <div className="lk-brandbar">Nova<span className="lk-brand-grad">Dialer</span></div>

      <form className={`lk-form${shake ? ' lk-shake' : ''}`} onSubmit={onEnter} noValidate>
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="2" aria-hidden="true" style={{ filter: 'drop-shadow(0 1px 3px rgba(0,0,0,0.9))' }}>
          <rect x="3" y="10" width="18" height="11" rx="2" />
          <path key={armId} d="M7 10V7a5 5 0 0 1 10 0v3" style={{ transformOrigin: '12px 10px', transition: 'transform 0.35s cubic-bezier(0.34,1.56,0.64,1)', transform: touched ? 'translateY(-2px) rotate(-12deg)' : 'none', ...(armId > 0 ? { animation: 'lk-shackle-close 1.5s cubic-bezier(.5,0,.9,.6) forwards' } : null) }} />
        </svg>

        <input
          className="lk-user"
          ref={userEl}
          type="text"
          placeholder="Usuario"
          autoComplete="username"
          autoCapitalize="none"
          spellCheck={false}
          maxLength={64}
          value={username}
          onChange={(e) => { setUsername(e.target.value); userRef.current = e.target.value; if (error) setError(''); }}
          disabled={phase !== 'idle'}
          aria-label="Usuario"
        />

        <div className="lk-bezel" onPointerEnter={() => { hover.current = true; engage(); }} onPointerLeave={() => { hover.current = false; release(); }} onFocus={engage} onBlur={() => { if (!hover.current) release(); }}>{armId > 0 && <i key={armId} className="lk-sweep" aria-hidden />}<div className="lk-recess"><div className="lk-lock-row">
          {steps.map((s, i) => (
            <div key={i} className={spin[i] ? 'lk-wheel is-spin' : 'lk-wheel'}>
              <button type="button" tabIndex={-1} className="lk-wheel-arrow" onClick={() => bump(i, 1)} aria-label="Subir dígito">▲</button>
              <div
                className="lk-wheel-window lk-wheelwin"
                role="spinbutton"
                tabIndex={0}
                aria-label={`Dígito ${i + 1} de 6`}
                aria-valuemin={0} aria-valuemax={9} aria-valuenow={mod10(s)}
                onWheel={(e) => { e.preventDefault?.(); bump(i, e.deltaY > 0 ? 1 : -1); }}
                onKeyDown={(e) => {
                  if (e.key === 'ArrowUp') { e.preventDefault(); bump(i, 1); }
                  else if (e.key === 'ArrowDown') { e.preventDefault(); bump(i, -1); }
                  else if (/^[0-9]$/.test(e.key)) {
                    e.preventDefault(); setDigit(i, Number(e.key));
                    const next = e.currentTarget.closest('.lk-lock-row')?.querySelectorAll('.lk-wheelwin')[i + 1];
                    if (next) next.focus();
                  }
                }}
                onPointerDown={(e) => {
                  moved.current.add(i);
                  if (e.pointerType === 'mouse' && e.button !== 0) return;
                  const st = { y: e.clientY, acc: 0 };
                  const move = (ev) => {
                    st.acc += st.y - ev.clientY; st.y = ev.clientY;
                    while (Math.abs(st.acc) >= 22) { bump(i, st.acc > 0 ? 1 : -1); st.acc -= Math.sign(st.acc) * 22; }
                  };
                  const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', up); };
                  window.addEventListener('pointermove', move); window.addEventListener('pointerup', up); window.addEventListener('pointercancel', up);
                }}
              >
                <div className="lk-cyl" style={{ transform: `translateZ(-37px) rotateX(${s * 36}deg)` }}>
                  {FACE_ANGLES.map((d) => (
                    <div key={d} className="lk-face" style={{ transform: `rotateX(${-d * 36}deg) translateZ(37px)` }}>{d}</div>
                  ))}
                </div>
                <div className="lk-groove" style={{ top: 26 }} />
                <div className="lk-groove" style={{ top: 50 }} />
                <div className="lk-shade" />
              </div>
              <button type="button" tabIndex={-1} className="lk-wheel-arrow" onClick={() => bump(i, -1)} aria-label="Bajar dígito">▼</button>
            </div>
          ))}
        </div></div></div>

        <div
          className="lk-secure-label"
          role="status"
          aria-live="polite"
          style={secureError ? { opacity: 1, transform: 'none', color: '#fca5a5' } : (touched ? { opacity: 1, transform: 'none' } : { opacity: 0, transform: 'translateY(-4px)' })}
        >
          <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" aria-hidden="true"><path d="M20 6 9 17l-5-5" /></svg>
          {secureText}
        </div>

        {needCaptcha && <div ref={capBox} className="lk-captcha" />}

        <button type="submit" className="lk-btn" style={{ width: 260, marginTop: 2 }} disabled={phase !== 'idle'}>Entrar</button>
        <button type="button" className="lk-link" onClick={onClassic}>¿Olvidaste tu combinación? · Acceso con usuario</button>
      </form>

      {(verifying || unlocked) && (
        <div className="lk-overlay" aria-live="polite" aria-label="Verificando acceso">
          <div className="lk-stagewrap">
            <div className="lk-stage" style={{ '--k': scale }}>
              <div style={{ position: 'absolute', inset: 0, transformOrigin: '942px 428px', animation: unlocked ? 'lk-dive 2.3s cubic-bezier(0.6,0,0.9,0.5) forwards' : 'lk-camin 4.3s cubic-bezier(0.3,0,0.6,1) forwards', ...flowVars }}>
                <SceneImg />
                <div style={{ position: 'absolute', inset: 0, WebkitMaskImage: 'linear-gradient(90deg,#000 0%,#000 52%,transparent 64%)', maskImage: 'linear-gradient(90deg,#000 0%,#000 52%,transparent 64%)' }}>
                  <div className="lk-flowL" style={{ position: 'absolute', inset: 0 }}><SceneImg filter="brightness(2.3) saturate(1.5) contrast(1.1)" /></div>
                </div>
                <div style={{ position: 'absolute', inset: 0, WebkitMaskImage: 'linear-gradient(90deg,transparent 0%,transparent 70%,#000 80%)', maskImage: 'linear-gradient(90deg,transparent 0%,transparent 70%,#000 80%)' }}>
                  <div className="lk-flowR" style={{ position: 'absolute', inset: 0 }}><SceneImg filter="brightness(2.3) saturate(1.5) contrast(1.1)" /></div>
                </div>
                <Packets />
                <div style={{ position: 'absolute', inset: 0, mixBlendMode: 'screen', WebkitMaskImage: lockMask, maskImage: lockMask, transition: 'opacity 0.6s ease', opacity: unlocked ? 0.9 : Math.min(0.85, 0.15 + stage * 0.15) }}>
                  <SceneImg filter="brightness(1.5) saturate(1.3)" />
                </div>
                <div style={{ position: 'absolute', inset: 0, WebkitMaskImage: lockMask, maskImage: lockMask, display: verifying ? 'block' : 'none' }}>
                  <div className="lk-scanimg" style={{ position: 'absolute', inset: 0 }}><SceneImg filter="brightness(2.8) saturate(1.2)" /></div>
                </div>
                <div style={{ position: 'absolute', left: 770, top: 345, width: 260, height: 260, overflow: 'hidden', transform: 'rotate(-14deg) skewX(-10deg)', fontFamily: 'ui-monospace,Menlo,monospace', fontSize: 12, lineHeight: '13px', color: '#d8fbff', mixBlendMode: 'screen', textShadow: '0 0 6px #67e8f9', WebkitMaskImage: 'radial-gradient(circle at 50% 50%,#000 30%,transparent 70%)', maskImage: 'radial-gradient(circle at 50% 50%,#000 30%,transparent 70%)', opacity: verifying ? 0.55 : (unlocked ? 0.25 : 0), transition: 'opacity 0.5s' }}>
                  <BinaryColumns />
                </div>
                <div className="lk-keypulse" style={{ position: 'absolute', left: 942, top: 428, width: 120, height: 120, margin: '-60px 0 0 -60px', borderRadius: '50%', background: 'radial-gradient(circle,rgba(255,255,255,0.95) 0%,rgba(103,232,249,0.6) 25%,rgba(34,211,238,0) 70%)', mixBlendMode: 'screen', opacity: unlocked ? 1 : 0.4 + stage * 0.12 }} />
                <div style={{ position: 'absolute', inset: 0, WebkitMaskImage: lockMask, maskImage: lockMask, transition: 'opacity 0.35s ease', opacity: unlocked ? 1 : 0 }}>
                  <SceneImg filter="hue-rotate(-68deg) saturate(1.9) brightness(1.45)" />
                </div>
                <div style={{ position: 'absolute', inset: 0, mixBlendMode: 'screen', background: 'radial-gradient(circle at 942px 428px, rgba(220,255,230,1) 0%, rgba(74,222,128,0.6) 18%, rgba(0,0,0,0) 50%)', opacity: 0, animation: unlocked ? 'lk-flashG 0.9s ease-out forwards' : 'none' }} />
              </div>
            </div>
          </div>

          <div className="lk-statusbox">
            <div style={{ fontFamily: "'Bricolage Grotesque',system-ui,sans-serif", fontSize: 22, fontWeight: 600, letterSpacing: '0.06em', textTransform: 'uppercase', animation: verifying ? 'lk-glitch 0.7s steps(1) infinite' : 'none', color: unlocked ? '#4ade80' : (stage === 3 ? '#fca5a5' : '#e0fbff'), textShadow: `0 0 14px ${unlocked ? 'rgba(74,222,128,0.7)' : 'rgba(34,211,238,0.6)'}` }}>{statusText}</div>
            <div style={{ width: 'min(420px,80vw)', height: 5, borderRadius: 3, background: 'rgba(255,255,255,0.12)', overflow: 'hidden' }}>
              <div style={{ height: '100%', borderRadius: 3, width: `${Math.max(3, p)}%`, transition: 'width 0.12s linear, background 0.4s ease', background: unlocked ? '#4ade80' : 'linear-gradient(90deg,#22d3ee,#a78bfa)' }} />
            </div>
            <div style={{ fontFamily: 'ui-monospace,Menlo,monospace', fontSize: 11, letterSpacing: '0.14em', color: 'rgba(165,243,252,0.7)' }}>TLS 1.3 · AES-256-GCM · SHA-256</div>
          </div>

          <div className="lk-logbox">
            <div style={{ position: 'absolute', top: 8, left: 14, fontSize: 10, letterSpacing: '0.2em', color: 'rgba(103,232,249,0.7)' }}>NOVA//SECURE-AUTH v4.2 — LIVE LOG</div>
            {log.map((l, i) => (
              <div key={i} style={{ color: LOG_COLOR[l[1]], whiteSpace: 'nowrap', textShadow: `0 0 6px ${LOG_COLOR[l[1]]}55` }}>{l[0]}</div>
            ))}
          </div>

          <div className="lk-pctbox lk-flicker">
            <div style={{ fontSize: 11, letterSpacing: '0.25em', color: 'rgba(103,232,249,0.75)' }}>DESCIFRANDO</div>
            <div className="lk-pct" style={{ fontSize: 64, fontWeight: 700, lineHeight: 1, color: unlocked ? '#4ade80' : '#e0fbff', textShadow: `0 0 22px ${unlocked ? 'rgba(74,222,128,0.8)' : 'rgba(34,211,238,0.8)'}` }}>{String(p).padStart(3, '0')}%</div>
            <div style={{ fontSize: 11, color: 'rgba(165,243,252,0.6)', wordBreak: 'break-all', marginTop: 4 }}>{hash}</div>
            <div style={{ marginTop: 10, fontSize: 11, letterSpacing: '0.16em', color: '#fca5a5' }}>{threat}</div>
          </div>

          <div className="lk-redpulse" style={{ position: 'absolute', inset: 0, pointerEvents: 'none', boxShadow: 'inset 0 0 180px 40px rgba(239,68,68,0.5)', display: verifying && stage === 3 ? 'block' : 'none' }} />
          <div style={{ position: 'absolute', inset: 0, pointerEvents: 'none', background: 'repeating-linear-gradient(180deg, rgba(0,0,0,0) 0px, rgba(0,0,0,0) 2px, rgba(0,0,0,0.12) 3px)' }} />
          <div style={{ position: 'absolute', inset: 0, pointerEvents: 'none', background: 'radial-gradient(ellipse 80% 75% at 55% 50%, transparent 50%, rgba(0,0,0,0.75) 100%)' }} />
          <div style={{ position: 'absolute', inset: 0, background: '#eafff2', pointerEvents: 'none', opacity: 0, animation: unlocked ? 'lk-white 2.3s ease-in forwards' : 'none' }} />
        </div>
      )}
    </div>
  );
}
