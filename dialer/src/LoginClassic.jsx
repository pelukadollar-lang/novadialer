import { useState, useEffect, useRef } from 'react';
import { API } from './api';
import './Login.css';

/* ── Íconos inline (outline, 1.75px) ── */
const svgProps = { viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.75, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true };
const IconUser = () => (
  <svg {...svgProps}><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" /><circle cx="12" cy="7" r="4" /></svg>
);
const IconLock = () => (
  <svg {...svgProps}><rect x="3" y="11" width="18" height="11" rx="2" /><path d="M7 11V7a5 5 0 0 1 10 0v4" /></svg>
);
const IconShield = () => (
  <svg {...svgProps}><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" /></svg>
);
const IconEye = () => (
  <svg {...svgProps}><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z" /><circle cx="12" cy="12" r="3" /></svg>
);
const IconEyeOff = () => (
  <svg {...svgProps}><path d="M9.9 4.24A9.1 9.1 0 0 1 12 4c6.5 0 10 7 10 7a17.6 17.6 0 0 1-2.16 3.19M6.6 6.6A17.4 17.4 0 0 0 2 12s3.5 7 10 7a9.7 9.7 0 0 0 5.4-1.6" /><path d="M14.12 14.12a3 3 0 1 1-4.24-4.24" /><path d="M2 2l20 20" /></svg>
);
const IconAlert = () => (
  <svg {...svgProps}><path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z" /><path d="M12 9v4M12 17h.01" /></svg>
);
const IconCheck = () => (
  <svg {...svgProps}><path d="M20 6 9 17l-5-5" /></svg>
);
const IconArrow = () => (
  <svg {...svgProps} strokeWidth={2.25}><path d="M5 12h14M12 5l7 7-7 7" /></svg>
);
const IconTelegram = () => (
  <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden><path d="M11.944 0A12 12 0 0 0 0 12a12 12 0 0 0 12 12 12 12 0 0 0 12-12A12 12 0 0 0 12 0a12 12 0 0 0-.056 0zm4.962 7.224c.1-.002.321.023.465.14a.506.506 0 0 1 .171.325c.016.093.036.306.02.472-.18 1.898-.962 6.502-1.36 8.627-.168.9-.499 1.201-.82 1.23-.696.065-1.225-.46-1.9-.902-1.056-.693-1.653-1.124-2.678-1.8-1.185-.78-.417-1.21.258-1.91.177-.184 3.247-2.977 3.307-3.23.007-.032.014-.15-.056-.212s-.174-.041-.249-.024c-.106.024-1.793 1.14-5.061 3.345-.48.33-.913.49-1.302.48-.428-.008-1.252-.241-1.865-.44-.752-.245-1.349-.374-1.297-.789.027-.216.325-.437.893-.663 3.498-1.524 5.83-2.529 6.998-3.014 3.332-1.386 4.025-1.627 4.476-1.635z"/></svg>
);
const IconWhatsApp = () => (
  <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden><path d="M12.04 2C6.58 2 2.13 6.45 2.13 11.91c0 1.75.46 3.46 1.32 4.95L2.05 22l5.25-1.38a9.9 9.9 0 0 0 4.74 1.2h.01c5.46 0 9.91-4.45 9.91-9.91 0-2.65-1.03-5.14-2.9-7.01A9.82 9.82 0 0 0 12.04 2zm0 1.67c2.2 0 4.26.86 5.82 2.42a8.2 8.2 0 0 1 2.41 5.82c0 4.54-3.7 8.23-8.24 8.23a8.2 8.2 0 0 1-4.19-1.15l-.3-.18-3.12.82.83-3.04-.2-.31a8.18 8.18 0 0 1-1.25-4.37c0-4.54 3.7-8.24 8.24-8.24zm-4.49 4.7c-.17 0-.44.06-.67.32-.23.26-.88.86-.88 2.1s.9 2.43 1.03 2.6c.13.17 1.76 2.79 4.35 3.8 2.15.84 2.59.68 3.06.63.47-.04 1.5-.61 1.72-1.2.21-.59.21-1.1.15-1.2-.06-.1-.23-.17-.47-.3-.25-.12-1.5-.74-1.73-.83-.23-.08-.4-.12-.57.13-.17.25-.65.82-.8 1-.14.17-.29.18-.54.06-.25-.13-1.05-.39-2-1.23-.74-.66-1.24-1.47-1.38-1.72-.14-.25-.02-.38.11-.5.11-.11.25-.3.37-.44.12-.15.16-.25.24-.42.08-.17.04-.31-.02-.44-.06-.13-.57-1.4-.78-1.9-.2-.5-.42-.43-.57-.44z"/></svg>
);

const reducedMotion = () =>
  typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/* Estado real de la red: ping al backend con latencia medida en el navegador */
function useNetworkStatus() {
  const [net, setNet] = useState({ state: 'checking', ms: null });
  useEffect(() => {
    let alive = true;
    const check = async () => {
      if (document.hidden) return;
      const t0 = performance.now();
      try {
        const res = await fetch(`${API}/ping`, { cache: 'no-store' });
        const ms = Math.round(performance.now() - t0);
        if (alive) setNet(res.ok ? { state: 'online', ms } : { state: 'down', ms: null });
      } catch {
        if (alive) setNet({ state: 'down', ms: null });
      }
    };
    check();
    const id = setInterval(check, 30000);
    document.addEventListener('visibilitychange', check);
    return () => { alive = false; clearInterval(id); document.removeEventListener('visibilitychange', check); };
  }, []);
  return net;
}

function NetworkStatus() {
  const { state, ms } = useNetworkStatus();
  const text = state === 'online'
    ? <>Network online <span className="lg-status-ms">· {ms} ms</span></>
    : state === 'down' ? 'Server not responding · retrying' : 'Checking network…';
  return (
    <p className="lg-status" data-state={state} aria-live="polite">
      <span className="lg-status-dot" aria-hidden />
      {text}
    </p>
  );
}

/* ── Titular 3D ──
   Cada letra sale del fondo de la pantalla hacia el usuario, el bloque gana relieve (extrusión)
   y se inclina siguiendo el ratón con un muelle; sin ratón flota solo. */
const H1_LINES = ['VoIP just', 'works.'];
const H1_POP_START = 380;   // ms: empieza mientras el campo naranja se abre
const H1_POP_STEP = 42;     // ms entre letras
const STATS = [['Uptime', '99.9%'], ['Countries', '180+'], ['Support', '24/7']];
const STAT_POP_START = 1250;

/* Letras sueltas con retardo escalonado; el span interior es el que salta en hover */
function PopChars({ text, start, step, offset = 0 }) {
  return (
    <span aria-hidden className="lg-pop">
      {[...text].map((ch, i) =>
        ch === ' '
          ? <span key={i} className="lg-space"> </span>
          : (
            <span key={i} className="lg-ch" style={{ animationDelay: `${start + (offset + i) * step}ms` }}>
              <span className="lg-chi">{ch}</span>
            </span>
          )
      )}
    </span>
  );
}

function Headline3D() {
  const ref = useRef(null);

  useEffect(() => {
    const el = ref.current;
    if (!el || reducedMotion()) return;
    const zone = el.closest('.lg-brand') || el;
    const fine = window.matchMedia('(hover: hover) and (pointer: fine)').matches;
    let tx = 0, ty = 0, cx = 0, cy = 0, inside = false, raf = 0;
    const t0 = performance.now();

    const onMove = (e) => {
      const r = zone.getBoundingClientRect();
      tx = (e.clientX - r.left) / r.width - 0.5;
      ty = (e.clientY - r.top) / r.height - 0.5;
      inside = true;
    };
    const onLeave = () => { inside = false; };

    const tick = (now) => {
      if (!inside) {
        // Flotación lenta cuando nadie mueve el ratón (y siempre en táctil)
        const t = (now - t0) / 1000;
        tx = Math.sin(t * 0.55) * 0.2;
        ty = Math.cos(t * 0.4) * 0.14;
      }
      // Muelle simple: se acerca al objetivo un 7% por frame, nunca salta
      cx += (tx - cx) * 0.07;
      cy += (ty - cy) * 0.07;
      el.style.transform = `perspective(1100px) rotateX(${(-cy * 18).toFixed(2)}deg) rotateY(${(cx * 24).toFixed(2)}deg)`;
      // El relieve se ve del lado contrario a la inclinación
      el.style.setProperty('--sx', (0.35 - cx * 1.3).toFixed(3));
      el.style.setProperty('--sy', (0.6 - cy * 1.3).toFixed(3));
      raf = requestAnimationFrame(tick);
    };

    const onVisibility = () => {
      cancelAnimationFrame(raf);
      if (!document.hidden) raf = requestAnimationFrame(tick);
    };

    if (fine) {
      zone.addEventListener('pointermove', onMove);
      zone.addEventListener('pointerleave', onLeave);
    }
    document.addEventListener('visibilitychange', onVisibility);
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      zone.removeEventListener('pointermove', onMove);
      zone.removeEventListener('pointerleave', onLeave);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  let offset = 0;
  return (
    <h1 id="lg-h1" ref={ref} className="lg-h1" aria-label={H1_LINES.join(' ')}>
      {H1_LINES.map((line) => {
        const node = (
          <span key={line} className="lg-line">
            <PopChars text={line} start={H1_POP_START} step={H1_POP_STEP} offset={offset} />
          </span>
        );
        offset += line.length;
        return node;
      })}
    </h1>
  );
}

/* ── Onda de voz ──
   Barras que se mueven como el audio de una llamada. Cada tecla da un golpe de energía,
   al enviar late como un tono de llamada y si falla se pone roja y cae. */
const WAVE_BARS = 56;
function VoiceWave({ kickRef, state }) {
  const ref = useRef(null);
  const stateRef = useRef(state);
  stateRef.current = state;

  useEffect(() => {
    const bars = ref.current ? [...ref.current.children] : [];
    const seeds = bars.map((_, i) => ({ speed: 1.6 + ((i * 7919) % 13) / 5, phase: (i * 2.39) % (Math.PI * 2) }));
    // Envolvente: más alto en el centro, como una forma de onda de voz
    const env = bars.map((_, i) => {
      const x = (i / (bars.length - 1)) * 2 - 1;
      return 0.35 + 0.65 * Math.exp(-x * x * 2.2);
    });
    const draw = (energy, t) => {
      for (let i = 0; i < bars.length; i++) {
        const wobble = 0.5 + 0.5 * Math.sin(t * seeds[i].speed + seeds[i].phase);
        const h = Math.max(0.08, Math.min(1, env[i] * (0.12 + energy * (0.35 + 0.65 * wobble))));
        bars[i].style.transform = `scaleY(${h.toFixed(3)})`;
        bars[i].style.opacity = (0.3 + 0.7 * h).toFixed(3);
      }
    };

    if (reducedMotion()) { draw(0.35, 1); return; }

    let energy = 0.38, raf = 0;
    kickRef.current = (amount = 0.35) => { energy = Math.min(1, energy + amount); };
    const tick = (now) => {
      const t = now / 1000;
      const st = stateRef.current;
      // Ritmo de tono de llamada: dos pulsos y pausa
      const ring = (t % 1.2) < 0.18 || ((t % 1.2) > 0.3 && (t % 1.2) < 0.48);
      const rest = st === 'busy' ? (ring ? 0.9 : 0.25) : st === 'error' ? 0.02 : 0.38;
      energy += (rest - energy) * (st === 'busy' ? 0.18 : 0.045);
      draw(energy, t);
      raf = requestAnimationFrame(tick);
    };
    const onVisibility = () => { cancelAnimationFrame(raf); if (!document.hidden) raf = requestAnimationFrame(tick); };
    document.addEventListener('visibilitychange', onVisibility);
    raf = requestAnimationFrame(tick);
    return () => { cancelAnimationFrame(raf); document.removeEventListener('visibilitychange', onVisibility); kickRef.current = null; };
  }, [kickRef]);

  return (
    <div ref={ref} className="lg-wave" data-state={state} aria-hidden>
      {Array.from({ length: WAVE_BARS }, (_, i) => <span key={i} />)}
    </div>
  );
}

function Wordmark() {
  return (
    <span className="lg-mark">
      {/* Anillos de "llamada entrante" alrededor del logo */}
      <span className="lg-mark-logo">
        <img src="/logo.png" alt="" className="lg-mark-img" width="48" height="48" />
      </span>
      <span className="lg-mark-name" aria-label="Glizzy Zaza">
        <PopChars text="Glizzy " start={0} step={34} />
        <span className="lg-mark-ship"><PopChars text="Zaza" start={0} step={34} offset={4} /></span>
      </span>
    </span>
  );
}

/* ── hCaptcha site key (reemplaza con el tuyo de hcaptcha.com) ── */
const HCAPTCHA_SITE_KEY = import.meta.env.VITE_HCAPTCHA_SITE_KEY || 'f1383c4e-0f0a-415c-a1d0-a00a862ef304';

export default function LoginClassic({ onLogin }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [isForgot, setIsForgot] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [backupCodeInput, setBackupCodeInput] = useState('');
  const [backupResetToken, setBackupResetToken] = useState('');
  const [backupStep, setBackupStep] = useState('code');
  const [newPassword, setNewPassword] = useState('');
  const [newPasswordConfirm, setNewPasswordConfirm] = useState('');
  const [showPass, setShowPass] = useState(false);
  const [capsOn, setCapsOn] = useState(false);
  const formRef = useRef(null);
  const attempted = useRef(false);
  const brandRef = useRef(null);
  const kickRef = useRef(null);
  const [waveError, setWaveError] = useState(false);
  const [brandIn, setBrandIn] = useState(false);
  /* hCaptcha */
  const [captchaToken, setCaptchaToken] = useState('');
  const captchaRef = useRef(null);
  const captchaWidgetId = useRef(null);

  useEffect(() => {
    try {
      const raw = sessionStorage.getItem('novadialer_notice');
      if (!raw) return;
      sessionStorage.removeItem('novadialer_notice');
      const o = JSON.parse(raw);
      if (o && o.type === 'suspended' && o.message) setError(String(o.message));
    } catch { /* ignorar */ }
  }, []);

  /* El campo de marca anima al entrar en pantalla (en móvil está bajo el formulario) */
  useEffect(() => {
    const el = brandRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') { setBrandIn(true); return; }
    const io = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) { setBrandIn(true); io.disconnect(); }
    }, { threshold: 0.2 });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  /* ── hCaptcha: callback global + carga de script ── */
  useEffect(() => {
    // Callback global que hCaptcha llama cuando el usuario resuelve el captcha
    window._hcaptchaCallback = (token) => setCaptchaToken(token);
    window._hcaptchaExpired = () => setCaptchaToken('');

    if (!document.getElementById('hcaptcha-script')) {
      const s = document.createElement('script');
      s.id = 'hcaptcha-script';
      s.src = 'https://js.hcaptcha.com/1/api.js';
      s.async = true;
      s.defer = true;
      document.head.appendChild(s);
    }
    return () => {
      delete window._hcaptchaCallback;
      delete window._hcaptchaExpired;
    };
  }, [setCaptchaToken]);

  /* La onda se pone roja un momento cuando un intento falla */
  useEffect(() => {
    if (!error || !attempted.current) return;
    setWaveError(true);
    const id = setTimeout(() => setWaveError(false), 900);
    return () => clearTimeout(id);
  }, [error]);

  /* Shake del formulario cuando un intento falla (como el login de macOS) */
  useEffect(() => {
    if (!error || !attempted.current || !formRef.current || reducedMotion()) return;
    formRef.current.animate(
      [{ transform: 'translateX(0)' }, { transform: 'translateX(-7px)' }, { transform: 'translateX(6px)' },
       { transform: 'translateX(-4px)' }, { transform: 'translateX(2px)' }, { transform: 'translateX(0)' }],
      { duration: 380, easing: 'cubic-bezier(0.23, 1, 0.32, 1)' }
    );
  }, [error]);

  const trackCaps = (e) => setCapsOn(Boolean(e.getModifierState?.('CapsLock')));

  const submit = async (e) => {
    e.preventDefault();
    attempted.current = true;
    setError('');
    setSuccess('');
    const userTrim = String(username).trim();
    const passTrim = String(password).trim();

    if (isForgot) {
      if (backupStep === 'password') {
        const pt = String(newPassword).trim();
        const pc = String(newPasswordConfirm).trim();
        if (pt.length < 6) { setError('La contraseña debe tener al menos 6 caracteres.'); return; }
        if (pt !== pc) { setError('Las contraseñas no coinciden.'); return; }
        setSubmitting(true);
        try {
          const res = await fetch(`${API}/auth/reset-password`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ token: backupResetToken, password: pt }),
          });
          const data = await res.json().catch(() => ({}));
          setSubmitting(false);
          if (!res.ok) { setError(data.message || data.error || 'El enlace ha caducado o no es válido.'); return; }
          setBackupResetToken(''); setBackupStep('code'); setBackupCodeInput('');
          setNewPassword(''); setNewPasswordConfirm(''); setIsForgot(false); setError('');
          setSuccess('Contraseña actualizada. Ya puedes iniciar sesión.');
          return;
        } catch { setError('No se pudo conectar al servidor.'); setSubmitting(false); return; }
      }
      const codeTrim = String(backupCodeInput).trim().replace(/\s/g, '');
      if (!userTrim || !codeTrim) { setError('Indica tu usuario y el código de respaldo de 25 caracteres.'); return; }
      setSubmitting(true);
      try {
        const res = await fetch(`${API}/auth/verify-backup-code`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username: userTrim, backupCode: codeTrim }),
        });
        const data = await res.json().catch(() => ({}));
        setSubmitting(false);
        if (!res.ok || !data.resetToken) { setError(data.message || data.error || 'Código inválido o ya utilizado.'); return; }
        setBackupResetToken(data.resetToken); setBackupStep('password'); setError(''); setSuccess('');
        return;
      } catch { setError('No se pudo conectar al servidor.'); setSubmitting(false); return; }
    }

    /* Verificar hCaptcha antes de enviar */
    if (!captchaToken) {
      setError('Por favor completa la verificación de seguridad.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch(`${API}/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: userTrim, password: passTrim, captchaToken }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setSubmitting(false);
        /* Resetear hCaptcha en cada error para que el usuario obtenga un token fresco */
        if (captchaWidgetId.current !== null && window.hcaptcha) {
          window.hcaptcha.reset(captchaWidgetId.current);
          setCaptchaToken('');
        }
        if (res.status === 429) { setError('Demasiados intentos. Espera unos 15 minutos.'); return; }
        const connFail = res.status === 0 || res.status >= 502;
        const msg = data.error || data.message;
        if (connFail || (res.status >= 500 && !msg)) { setError('El servidor está reiniciando, intenta de nuevo en unos segundos.'); return; }
        setError(msg || 'Error');
        return;
      }
      if (!data.token || !data.user) { setError('La API no devolvió sesión. Revisa el servidor.'); setSubmitting(false); return; }
      onLogin(data.token, data.user, data.accessCodeNew || null);
    } catch { setError('El servidor no responde. Intenta en unos segundos.'); setSubmitting(false); }
  };

  const startRecovery = () => { setIsForgot(true); setError(''); setSuccess(''); setShowPass(false); };
  const backToSignIn = () => {
    setIsForgot(false); setBackupStep('code'); setBackupResetToken(''); setBackupCodeInput('');
    setNewPassword(''); setNewPasswordConfirm(''); setError(''); setSuccess(''); setShowPass(false);
  };

  const showMainForm = !isForgot;
  const showRecoveryCodeStep = isForgot && backupStep === 'code';
  const showRecoveryPasswordStep = isForgot && backupStep === 'password';
  const mode = showMainForm ? 'login' : backupStep;

  const formTitle = showMainForm ? 'Sign in' : backupStep === 'password' ? 'Set a new password' : 'Recover your account';
  const formSub = showMainForm
    ? 'Use the username and password of your Glizzy Zaza account.'
    : backupStep === 'password' ? 'At least 6 characters. You’ll sign in with it next.' : 'Enter your username and the 25-character backup code you saved. It is case-sensitive.';
  const btnLabel = submitting
    ? (isForgot ? 'Verifying…' : 'Signing in…')
    : backupStep === 'password' && isForgot
      ? 'Change password'
      : isForgot ? 'Verify code' : 'Sign in';

  const passType = showPass ? 'text' : 'password';
  const passToggle = (
    <button
      type="button"
      className="lg-reveal"
      onClick={() => setShowPass((v) => !v)}
      aria-label={showPass ? 'Hide password' : 'Show password'}
      aria-pressed={showPass}
    >
      {showPass ? <IconEyeOff /> : <IconEye />}
    </button>
  );

  return (
    <div className="lg">

      {/* ══ Columna del formulario (primera en móvil) ══ */}
      <main className="lg-main">
        <div className="lg-form-wrap">
          <header className="lg-topbar lg-in" style={{ '--i': 0 }}>
            <Wordmark />
          </header>
          <VoiceWave kickRef={kickRef} state={submitting ? 'busy' : waveError ? 'error' : 'idle'} />
          <NetworkStatus />

          <form ref={formRef} onSubmit={submit} className="lg-form" onKeyDown={(e) => { if (e.key.length === 1 || e.key === 'Backspace') kickRef.current?.(e.key === 'Backspace' ? 0.25 : 0.5); }}>
            <div key={mode} className="lg-swap">
              <div className="lg-head lg-in" style={{ '--i': 0 }}>
                <h2 className="lg-title" aria-label={formTitle}><PopChars text={formTitle} start={40} step={28} /></h2>
                <p className="lg-sub">{formSub}</p>
              </div>

              {(showMainForm || showRecoveryCodeStep) && (
                <div className="lg-field lg-in" style={{ '--i': 1 }}>
                  <label className="lg-label" htmlFor="lg-username">Username</label>
                  <div className="lg-input">
                    <IconUser />
                    <input
                      id="lg-username"
                      type="text"
                      placeholder="Your username"
                      value={username}
                      onChange={(e) => setUsername(e.target.value)}
                      required
                      autoComplete="username"
                      autoCapitalize="none"
                      spellCheck={false}
                    />
                  </div>
                </div>
              )}

              {showRecoveryCodeStep && (
                <div className="lg-field lg-in" style={{ '--i': 2 }}>
                  <label className="lg-label" htmlFor="lg-backup">Backup code</label>
                  <div className="lg-input">
                    <IconShield />
                    <input
                      id="lg-backup"
                      type="text"
                      placeholder="Exactly as you saved it"
                      value={backupCodeInput}
                      onChange={(e) => setBackupCodeInput(e.target.value)}
                      maxLength={30}
                      autoComplete="one-time-code"
                      autoCapitalize="none"
                      autoCorrect="off"
                      spellCheck={false}
                      className="lg-code"
                    />
                  </div>
                </div>
              )}

              {showMainForm && (
                <div className="lg-field lg-field--pass lg-in" style={{ '--i': 2 }}>
                  <label className="lg-label" htmlFor="lg-password">Password</label>
                  <div className="lg-input">
                    <IconLock />
                    <input
                      id="lg-password"
                      type={passType}
                      placeholder="Your password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      onKeyDown={trackCaps}
                      onKeyUp={trackCaps}
                      onBlur={() => setCapsOn(false)}
                      required
                      autoComplete="current-password"
                      aria-describedby={capsOn ? 'lg-caps' : undefined}
                    />
                    {passToggle}
                  </div>
                  {/* Va después del input en el DOM para que Tab pase de Username a Password; el grid lo coloca junto a la etiqueta */}
                  <button type="button" className="lg-textlink lg-forgot" onClick={startRecovery}>Forgot password?</button>
                  {capsOn && <p id="lg-caps" className="lg-hint">Caps Lock is on</p>}
                </div>
              )}

              {showRecoveryPasswordStep && (
                <>
                  <div className="lg-field lg-in" style={{ '--i': 1 }}>
                    <label className="lg-label" htmlFor="lg-newpass">New password</label>
                    <div className="lg-input">
                      <IconLock />
                      <input id="lg-newpass" type={passType} placeholder="At least 6 characters" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} minLength={6} autoComplete="new-password" onKeyDown={trackCaps} onKeyUp={trackCaps} onBlur={() => setCapsOn(false)} />
                      {passToggle}
                    </div>
                  </div>
                  <div className="lg-field lg-in" style={{ '--i': 2 }}>
                    <label className="lg-label" htmlFor="lg-newpass2">Confirm password</label>
                    <div className="lg-input">
                      <IconLock />
                      <input id="lg-newpass2" type={passType} placeholder="Repeat it" value={newPasswordConfirm} onChange={(e) => setNewPasswordConfirm(e.target.value)} minLength={6} autoComplete="new-password" onKeyDown={trackCaps} onKeyUp={trackCaps} onBlur={() => setCapsOn(false)} />
                    </div>
                    {capsOn && <p className="lg-hint">Caps Lock is on</p>}
                  </div>
                </>
              )}
            </div>

            {/* hCaptcha — solo en login principal, no en recuperación */}
            {!isForgot && (
              <div
                className="h-captcha"
                data-sitekey={HCAPTCHA_SITE_KEY}
                data-theme="dark"
                data-callback="_hcaptchaCallback"
                data-expired-callback="_hcaptchaExpired"
                style={{ margin: '10px 0 4px' }}
              />
            )}

            {success && (
              <p className="lg-msg lg-msg--ok" role="status"><IconCheck />{success}</p>
            )}
            {error && (
              <p className="lg-msg lg-msg--err" role="alert"><IconAlert />{error}</p>
            )}

            <button type="submit" className="lg-btn lg-in" style={{ '--i': 3 }} disabled={submitting} aria-busy={submitting}>
              <span key={btnLabel} className="lg-btn-label">{btnLabel}</span>
              {submitting ? <span className="lg-spinner" aria-hidden /> : <IconArrow />}
            </button>

            {isForgot && (
              <button type="button" className="lg-textlink lg-back" onClick={backToSignIn}>
                Back to sign in
              </button>
            )}
          </form>

          <p className="lg-contact lg-in" style={{ '--i': 4 }}>
            No account yet? Message us on{' '}
            <a href="https://t.me/peluka20" target="_blank" rel="noopener noreferrer"><IconTelegram />Telegram</a>
            {' '}or{' '}
            <a href="https://wa.me/19292314355" target="_blank" rel="noopener noreferrer"><IconWhatsApp />WhatsApp</a>.
          </p>
        </div>

        {/* ══ Aviso anti-estafa ══ */}
        <aside className="lg-notice lg-in" style={{ '--i': 5 }} aria-label="Advertencia de estafa">
          <IconAlert />
          <p>
            <strong>Advertencia de estafa.</strong> Personas se hacen pasar por nosotros para ofrecer cuentas VoIP.{' '}
            <strong>No cobro nada por contacto oficial.</strong> Contacto único:{' '}
            <a href="https://t.me/peluka20" target="_blank" rel="noopener noreferrer">Telegram @peluka20</a>
            {' · '}
            <a href="https://wa.me/19292314355" target="_blank" rel="noopener noreferrer">WhatsApp +1 929-231-4355</a>
          </p>
        </aside>
      </main>

      {/* ══ Campo de marca ══ */}
      <section ref={brandRef} className={`lg-brand ${brandIn ? 'is-in' : 'is-wait'}`} aria-labelledby="lg-h1">
        <div className="lg-pitch">
          <Headline3D />
          <p className="lg-h2 lg-up" style={{ '--i': 2 }}>No KYC. Any caller ID.</p>
          <p className="lg-desc lg-up" style={{ '--i': 3 }}>
            Premium termination on stable routes. Your balance and every call’s analytics update in real time.
          </p>
          <ul className="lg-feats lg-up" style={{ '--i': 4 }}>
            <li>Any caller ID supported, no restrictions</li>
            <li>No KYC: sign up and start calling</li>
            <li>Stable global routes, worldwide coverage</li>
            <li>Instant activation and 24/7 support</li>
          </ul>
        </div>

        <dl className="lg-stats">
          {STATS.map(([label, value], s) => (
            <div key={label}>
              <dt className="lg-up" style={{ '--i': 5 + s * 0.5 }}>{label}</dt>
              <dd aria-label={value}><PopChars text={value} start={STAT_POP_START + s * 160} step={55} /></dd>
            </div>
          ))}
        </dl>
      </section>
    </div>
  );
}
