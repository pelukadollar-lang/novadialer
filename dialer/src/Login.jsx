import { useState, useRef } from 'react';
import LockLogin from './LockLogin';
import LoginClassic from './LoginClassic';
import './LockLogin.css';

/* hCaptcha se renderiza solo al cargar su script: al cambiar de pantalla lo recargamos
   para que el widget de la pantalla nueva aparezca. */
function reloadCaptchaScript() {
  try {
    document.getElementById('hcaptcha-script')?.remove();
    delete window.hcaptcha;
  } catch { /* nada */ }
}

/* Aviso de código nuevo: se muestra una sola vez (en el servidor solo queda un hash). */
function NewCodeModal({ code, onDone }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try { await navigator.clipboard.writeText(code); setCopied(true); } catch { /* sin portapapeles */ }
  };
  return (
    <div className="lk-modal" role="dialog" aria-modal="true" aria-label="Tu código de acceso">
      <div className="lk-modal-card">
        <h2>Tu combinación del candado</h2>
        <p>Desde ahora entras con estas 5 ruedas, sin usuario. <b>Anótala ahora</b>: por seguridad no se vuelve a mostrar.</p>
        <div className="lk-modal-digits" aria-label={`Código ${code.split('').join(' ')}`}>
          {code.split('').map((d, i) => <span key={i}>{d}</span>)}
        </div>
        <div className="lk-modal-row">
          <button type="button" className="lk-btn" onClick={copy}>{copied ? 'Copiado ✓' : 'Copiar'}</button>
          <button type="button" className="lk-btn" onClick={onDone}>Ya lo anoté, entrar</button>
        </div>
      </div>
    </div>
  );
}

export default function Login({ onLogin }) {
  const [view, setView] = useState('lock');
  const [newCode, setNewCode] = useState(null);
  const pending = useRef(null);

  const finish = (token, user, accessCodeNew) => {
    if (accessCodeNew) { pending.current = [token, user]; setNewCode(accessCodeNew); return; }
    onLogin(token, user);
  };
  const go = (v) => { reloadCaptchaScript(); setView(v); };

  return (
    <>
      {view === 'classic'
        ? (
          <>
            <LoginClassic onLogin={finish} />
            <button type="button" className="lk-back" onClick={() => go('lock')}>← Volver al candado</button>
          </>
        )
        : <LockLogin onLogin={finish} onClassic={() => go('classic')} />}
      {newCode && (
        <NewCodeModal code={newCode} onDone={() => { const [t, u] = pending.current || []; setNewCode(null); if (t) onLogin(t, u); }} />
      )}
    </>
  );
}
